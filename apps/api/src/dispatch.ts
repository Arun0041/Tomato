import { zone } from "./zones.js";
import { partner, plan } from "./routing.js";
import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { Prisma, type Rider } from "@prisma/client";
import {
  db,
  env,
  redis,
  check,
  Fault,
  point,
  uuid,
  log,
  type Tx,
} from "./core.js";
import { lock, event } from "./orders.js";
import { allow } from "./auth.js";

export async function position(id: string) {
  const data = await redis.get("pos:" + id);
  return data ? point.parse(JSON.parse(data)) : null;
}
export async function nearby(lat: number, lng: number, radius: number) {
  const list = (await redis.geosearch(
    "geo",
    "FROMLONLAT",
    lng,
    lat,
    "BYRADIUS",
    radius,
    "km",
    "ASC",
    "WITHDIST",
  )) as [string, string][];
  if (!list.length) return [];
  const seen = await redis.zmscore("seen", ...list.map(([id]) => id));
  return list.filter(
    (_, i) => Number(seen[i]) > Date.now() - env.RIDER_OFFLINE_SECONDS * 1000,
  );
}
export async function cleanup() {
  await redis.eval(
    `local stale=redis.call('ZRANGEBYSCORE','seen','-inf',ARGV[1],'LIMIT',0,500)
 for _,id in ipairs(stale) do redis.call('ZREM','geo',id);redis.call('ZREM','seen',id);redis.call('DEL','pos:'..id) end
 return #stale`,
    0,
    Date.now() - env.RIDER_OFFLINE_SECONDS * 1000,
  );
}
export async function dispatch(id: string) {
  return db.$transaction(async (tx) => {
    const o = await lock(tx, id);
    if (
      o.status !== "READY" ||
      (await tx.assignment.findUnique({ where: { order_id: id } }))
    )
      return;
    const pending = await tx.offer.findFirst({
      where: { order_id: id, status: "PENDING" },
    });
    if (pending) {
      const n =
        await tx.$executeRaw`UPDATE dispatch_offers SET status='EXPIRED' WHERE id=${pending.id}::uuid AND expires<=clock_timestamp() AND status='PENDING'`;
      if (!n) return;
      await tx.rider.update({
        where: { id: pending.rider_id },
        data: { reserved: { decrement: 1 } },
      });
      await tx.incident.createMany({
        data: [{ order_id: id, reason: "OFFER_TIMEOUT" }],
        skipDuplicates: true,
      });
      // Release this rider lock before competing for another rider.
      await event(tx, id, "retry");
      return;
    }
    // Duplicate recovery jobs should respect the current retry schedule.
    if (o.attempts > 0 && o.next_try.getTime() > Date.now() + 20) return;
    const restaurant = await tx.restaurant.findUniqueOrThrow({
      where: { id: o.restaurant_id },
    });
    const surge =
      env.ENABLE_SURGE_DISPATCH &&
      JSON.parse((await redis.get("zones")) ?? "{}")[zone(restaurant)]?.high;
    const radius = surge
      ? env.DISPATCH_MAX_RADIUS_KM
      : Math.min(
          env.DISPATCH_MAX_RADIUS_KM,
          env.DISPATCH_RADIUS_KM * 2 ** Math.min(o.attempts, 8),
        );
    const candidates = await nearby(restaurant.lat, restaurant.lng, radius);
    while (candidates.length) {
      const ids = Prisma.join(candidates.map(([r]) => Prisma.sql`${r}::uuid`));
      // Inspect candidates in distance order. SKIP LOCKED avoids waiting on another batch planner.
      const [rider] = await tx.$queryRaw<
        Rider[]
      >`SELECT r.* FROM unnest(ARRAY[${ids}]) WITH ORDINALITY c(id,rank)
 JOIN riders r ON r.id=c.id WHERE r.occupied+r.reserved<r.capacity
 AND NOT EXISTS (SELECT 1 FROM dispatch_offers d WHERE d.order_id=${id}::uuid AND d.rider_id=r.id AND d.status='EXPIRED' AND d.expires>clock_timestamp()-interval '60 seconds')
 ORDER BY c.rank LIMIT 1 FOR UPDATE OF r SKIP LOCKED`;
      if (!rider) break;
      const pos = await position(rider.id);
      const index = candidates.findIndex(([r]) => r === rider.id);
      if (!pos) {
        candidates.splice(index, 1);
        continue;
      }
      if (env.ENABLE_ORDER_BATCHING && rider.occupied + rider.reserved) {
        const second = await partner(tx, rider.id, o, true);
        if (
          rider.occupied + rider.reserved >= 2 ||
          !second ||
          !plan(pos, { ...o, restaurant }, second)
        ) {
          candidates.splice(index, 1);
          continue;
        }
      }
      {
        const offer = randomUUID(),
          distance = Number(candidates.find(([r]) => r === rider.id)![1]);
        await tx.rider.update({
          where: { id: rider.id },
          data: { reserved: { increment: 1 } },
        });
        const [row] = await tx.$queryRaw<
          { expires: Date }[]
        >`INSERT INTO dispatch_offers(id,order_id,rider_id,distance,created,expires)
 SELECT ${offer}::uuid,${id}::uuid,${rider.id}::uuid,${distance},t,t+${env.OFFER_TIMEOUT_SECONDS}*interval '1 second' FROM (SELECT clock_timestamp()::timestamp(3) t) times RETURNING expires`;
        await event(tx, id, "expire", row.expires);
        log.info(
          {
            order_id: id,
            rider_id: rider.id,
            offer_id: offer,
            latency_ms: Date.now() - o.ready_at!.getTime(),
          },
          "offered",
        );
        return;
      }
    }
    const next_try = new Date(
      Date.now() +
        Math.min(surge ? 2000 : 8000, 500 * 2 ** Math.min(5, o.attempts)),
    );
    await tx.order.update({
      where: { id },
      data: { next_try, attempts: { increment: 1 } },
    });
    await event(tx, id, "retry", next_try);
  });
}
async function accept(tx: Tx, rider_id: string, id: string) {
  const offer = await tx.offer.findUnique({ where: { id } });
  check(offer, 404, "OFFER_NOT_FOUND");
  check(offer.rider_id === rider_id);
  const order_id = offer.order_id;
  const order = await lock(tx, order_id);
  const expired = new Fault(
    409,
    "OFFER_EXPIRED",
    "This delivery offer has expired",
  );
  if (offer.status === "EXPIRED") throw expired;
  check(order.status === "READY", 409, "ORDER_UNAVAILABLE");
  await tx.$queryRaw`SELECT id FROM riders WHERE id=${rider_id}::uuid FOR UPDATE`;
  const [current] = await tx.$queryRaw<
    { status: string; late: boolean }[]
  >`SELECT status,expires<=clock_timestamp() late FROM dispatch_offers WHERE id=${id}::uuid FOR UPDATE`;
  if (
    current.status === "EXPIRED" ||
    (current.status === "PENDING" && current.late)
  )
    throw expired;
  check(current.status === "PENDING", 409, "OFFER_UNAVAILABLE");
  check(await position(rider_id), 409, "RIDER_OFFLINE");
  // Test and stamp the same database instant, including time spent waiting for locks.
  if (
    !(await tx.$executeRaw`WITH instant AS MATERIALIZED (SELECT clock_timestamp()::timestamp(3) t)
 UPDATE dispatch_offers SET status='ACCEPTED',accepted=t FROM instant WHERE id=${id}::uuid AND status='PENDING' AND expires>t`)
  )
    throw expired;
  check(
    await tx.$executeRaw`UPDATE riders SET reserved=reserved-1,occupied=occupied+1 WHERE id=${rider_id}::uuid AND reserved>0 AND occupied<capacity`,
    409,
    "CAPACITY_CONFLICT",
  );
  const assignment = await tx.assignment.create({
    data: { order_id, rider_id, offer_id: id },
  });
  await event(tx, order_id, "assignment");
  return assignment;
}
export function riders(app: Express) {
  app.use("/api/riders/:id", allow("RIDER"), (req, res, next) => {
    check(req.actor.id === uuid.parse(req.params.id));
    next();
  });
  app.post("/api/riders/:id/offline", async (req, res) => {
    const id = req.actor.id;
    await redis
      .multi()
      .zrem("geo", id)
      .zrem("seen", id)
      .del("pos:" + id)
      .publish("live", "location:" + id)
      .exec();
    res.json({ ok: true });
  });
  app.post("/api/riders/:id/location", async (req, res) => {
    const { lat, lng } = point.parse(req.body),
      id = req.actor.id;
    const result = await redis
      .multi()
      .geoadd("geo", lng, lat, id)
      .zadd("seen", Date.now(), id)
      .set(
        "pos:" + id,
        JSON.stringify({ lat, lng }),
        "EX",
        env.RIDER_OFFLINE_SECONDS,
      )
      .publish("live", "location:" + id)
      .exec();
    check(
      result?.every(([error]) => !error),
      503,
      "LOCATION_UNAVAILABLE",
    );
    res.json({ ok: true });
  });
  app.get("/api/riders/:id/offers", async (req, res) => {
    const id = req.actor.id;
    res.json({
      offers: (await position(id))
        ? await db.$queryRaw`SELECT id offer_id,order_id FROM dispatch_offers WHERE rider_id=${id}::uuid AND status='PENDING' AND expires>clock_timestamp()`
        : [],
    });
  });
  app.post("/api/riders/:id/offers/:offerId/accept", async (req, res) => {
    res.json(
      await db.$transaction((tx) =>
        accept(tx, req.actor.id, uuid.parse(req.params.offerId)),
      ),
    );
  });
}
