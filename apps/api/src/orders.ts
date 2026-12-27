import { z } from "zod";
import { Status, type Order } from "@prisma/client";
import type { Express } from "express";
import { allow } from "./auth.js";
import { db, check, point, uuid, hash, type Actor, type Tx } from "./core.js";

export const amount = z.int().positive().max(2147483647);
const item = z.strictObject({
  name: z.string().trim().min(1).max(150),
  quantity: z.int().positive().max(1000),
  price: amount,
});
export const createBody = z.strictObject({
  restaurant_id: uuid,
  delivery_location: point,
  items: z.array(item).min(1).max(100).optional(),
  total: amount.optional(),
});
export const statusBody = z.strictObject({ status: z.enum(Status) });
export function aliases(value: unknown) {
  const data = z.record(z.string(), z.unknown()).parse(value);
  for (const [a, b] of Object.entries({
    restaurantId: "restaurant_id",
    deliveryLocation: "delivery_location",
    orderId: "order_id",
  })) {
    if (a in data) {
      check(!(b in data), 400, "CONFLICTING_FIELDS");
      data[b] = data[a];
      delete data[a];
    }
  }
  return data;
}
export function normalize(input: unknown) {
  const body = createBody.parse(aliases(input));
  const calculated = body.items?.reduce(
    (total, i) => total + i.price * i.quantity,
    0,
  );
  const total = amount.parse(body.total ?? calculated);
  check(
    calculated === undefined || calculated === total,
    400,
    "TOTAL_MISMATCH",
  );
  return { ...body, total };
}
export async function lock(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${id}::uuid FOR UPDATE`;
  const order = await tx.order.findUnique({ where: { id } });
  check(order, 404, "ORDER_NOT_FOUND");
  return order;
}
export async function event(
  tx: Tx,
  order_id: string,
  kind: string,
  due?: Date,
) {
  await tx.outbox.create({ data: { order_id, kind, due } });
}
export async function visible(id: string, actor: Actor, client: Tx = db) {
  const o = await client.order.findUnique({ where: { id } });
  check(o, 404, "ORDER_NOT_FOUND");
  const a = await client.assignment.findUnique({ where: { order_id: id } });
  check(
    actor.role === "ADMIN" ||
      actor.id === o.customer_id ||
      actor.id === o.restaurant_id ||
      actor.id === a?.rider_id,
  );
  return { ...o, rider_id: a?.active ? a.rider_id : null };
}
const nextStatus: Partial<Record<Status, Status>> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "READY",
  READY: "PICKED_UP",
  PICKED_UP: "DELIVERED",
};
export function legal(from: Status, to: Status) {
  return (
    nextStatus[from] === to ||
    (to === "CANCELLED" && ["PLACED", "ACCEPTED", "READY"].includes(from))
  );
}
export async function release(tx: Tx, order_id: string) {
  const offer = await tx.offer.findFirst({
    where: { order_id, status: "PENDING" },
  });
  const assignment = await tx.assignment.findFirst({
    where: { order_id, active: true },
  });
  if (offer) {
    await tx.rider.update({
      where: { id: offer.rider_id },
      data: { reserved: { decrement: 1 } },
    });
    await tx.offer.update({
      where: { id: offer.id },
      data: { status: "CANCELLED" },
    });
  }
  if (assignment) {
    await tx.rider.update({
      where: { id: assignment.rider_id },
      data: { occupied: { decrement: 1 } },
    });
    await tx.assignment.update({
      where: { order_id },
      data: { active: false },
    });
  }
}
async function transition(tx: Tx, id: string, target: Status, actor: Actor) {
  const o = await lock(tx, id);
  const current = await visible(id, actor, tx);
  if (o.status === target) return o;
  check(
    legal(o.status, target),
    409,
    "INVALID_TRANSITION",
    `Cannot transition from ${o.status} to ${target}`,
  );
  if (target === "CANCELLED")
    check(
      o.status === "PLACED"
        ? actor.id === o.customer_id
        : actor.id === o.restaurant_id || actor.role === "ADMIN",
    );
  else if (target === "ACCEPTED" || target === "READY")
    check(actor.id === o.restaurant_id);
  else {
    check(current.rider_id, 409, "ASSIGNMENT_REQUIRED");
    check(current.rider_id === actor.id);
  }
  if (target === "ACCEPTED") check(o.paid, 409, "PAYMENT_REQUIRED");
  if (target === "CANCELLED" || target === "DELIVERED") await release(tx, id);
  const updated = await tx.order.update({
    where: { id },
    data: {
      status: target,
      ready_at: target === "READY" ? new Date() : undefined,
    },
  });
  await tx.history.create({ data: { order_id: id, status: target } });
  await event(tx, id, "status");
  if (target === "READY") await event(tx, id, "dispatch");
  return updated;
}
export async function serialize(tx: Tx, key: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key},0))`;
}
export function orders(app: Express) {
  app.post("/api/orders", allow("CUSTOMER"), async (req, res) => {
    const key = z
      .string()
      .trim()
      .min(1)
      .max(200)
      .parse(req.get("Idempotency-Key"));
    const body = normalize(req.body),
      customer_id = req.actor.id;
    const digest = hash(JSON.stringify(body));
    const result = await db.$transaction(async (tx) => {
      await serialize(tx, customer_id + key);
      const prior = await tx.key.findUnique({
        where: { customer_id_key: { customer_id, key } },
      });
      if (prior) {
        check(prior.hash === digest, 409, "IDEMPOTENCY_CONFLICT");
        return {
          order: await tx.order.findUniqueOrThrow({
            where: { id: prior.order_id },
          }),
          created: false,
        };
      }
      const { restaurant_id, total, items, delivery_location } = body;
      check(
        await tx.restaurant.findUnique({ where: { id: restaurant_id } }),
        404,
        "RESTAURANT_NOT_FOUND",
      );
      const order = await tx.order.create({
        data: { customer_id, restaurant_id, total, ...delivery_location },
      });
      const order_id = order.id;
      if (items)
        await tx.item.createMany({
          data: items.map((i) => ({ ...i, order_id })),
        });
      await tx.key.create({
        data: { customer_id, key, order_id, hash: digest },
      });
      await tx.history.create({ data: { order_id, status: "PLACED" } });
      return { order, created: true };
    });
    res.status(result.created ? 201 : 200).json(result.order);
  });
  app.get("/api/orders/:id", async (req, res) => {
    const id = uuid.parse(req.params.id);
    res.json({
      ...(await visible(id, req.actor)),
      items: await db.item.findMany({ where: { order_id: id } }),
    });
  });
  app.post("/api/orders/:id/status", async (req, res) => {
    const { status } = statusBody.parse(req.body);
    res.json(
      await db.$transaction((tx) =>
        transition(tx, uuid.parse(req.params.id), status, req.actor),
      ),
    );
  });
}
