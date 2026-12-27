import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { RequestHandler } from "express";
import { db, env, check, uuid, hash, redis } from "./core.js";
import { amount, lock, serialize, event } from "./orders.js";
export const payment = z.strictObject({
  id: z.string().min(1).max(200),
  type: z.literal("payment.succeeded"),
  data: z.strictObject({ order_id: uuid, amount }),
});
export function verify(raw: Buffer, header: string) {
  const match = /^t=(\d{1,12}),v1=([a-fA-F0-9]{64})$/.exec(header);
  if (
    !match ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(match[1])) >
      env.WEBHOOK_TOLERANCE_SECONDS
  )
    return false;
  return timingSafeEqual(
    createHmac("sha256", env.WEBHOOK_SECRET)
      .update(match[1] + ".")
      .update(raw)
      .digest(),
    Buffer.from(match[2], "hex"),
  );
}
export const webhook: RequestHandler = async (req, res) => {
  if (!req.raw || !verify(req.raw, req.get("X-Signature") ?? "")) {
    void redis.incr("signature_failures").catch(() => {});
    check(false, 401, "INVALID_SIGNATURE");
  }
  const digest = hash(req.raw);
  const { id, data } = payment.parse(req.body);
  const duplicate = await db.$transaction(async (tx) => {
    await serialize(tx, "event:" + id);
    const existing = await tx.webhook.findUnique({ where: { id } });
    if (existing) {
      check(existing.hash === digest, 409, "EVENT_CONFLICT");
      return true;
    }
    const order = await lock(tx, data.order_id);
    check(order.total === data.amount, 409, "AMOUNT_MISMATCH");
    check(!order.paid && order.status === "PLACED", 409, "PAYMENT_CONFLICT");
    await tx.webhook.create({ data: { id, order_id: order.id, hash: digest } });
    await tx.payment.create({ data });
    await tx.order.update({ where: { id: order.id }, data: { paid: true } });
    await event(tx, order.id, "payment");
    return false;
  });
  res.json({ received: true, duplicate });
};
