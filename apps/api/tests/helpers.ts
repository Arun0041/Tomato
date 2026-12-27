import request from "supertest";
import { createHmac, randomUUID } from "node:crypto";
import { expect, afterAll } from "vitest";
import { app } from "../src/app.js";
import { db, env, close } from "../src/core.js";
import { subscriber } from "../src/tracking.js";
export const api = request(app);
const cleanup: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const run of cleanup) await run();
  await subscriber.quit();
  await close();
});
export const auth = (token: string) => ({ Authorization: "Bearer " + token });
type User = { token: string; id: string };
export async function setup(n = 2, capacity = 1) {
  const near = { lat: Math.random() * 90 - 45, lng: Math.random() * 120 };
  const result = await api
    .post("/api/eval/actors")
    .send({
      near,
      riders: n,
      customers: 2,
      restaurants: 2,
      rider_capacity: capacity,
    })
    .expect(200);
  const { riders, customers, restaurants } = result.body as Record<
    string,
    User[]
  >;
  const [rider] = riders,
    [customer] = customers,
    [restaurant] = restaurants;
  const body = {
    restaurant_id: restaurant.id,
    total: 100,
    delivery_location: near,
  };
  const create = (key = randomUUID() as string, total = 100) =>
    api
      .post("/api/orders")
      .set(auth(customer.token))
      .set("Idempotency-Key", key)
      .send({ ...body, total });
  const change = (id: string, status: string, user = restaurant) =>
    api
      .post("/api/orders/" + id + "/status")
      .set(auth(user.token))
      .send({ status });
  const ready = async () => {
    const {
      body: { id },
    } = await create().expect(201);
    await pay(id).expect(200);
    await change(id, "ACCEPTED").expect(200);
    await change(id, "READY").expect(200);
    cleanup.push(async () => {
      const order = await db.order.findUnique({ where: { id } });
      if (order?.status === "READY") await change(id, "CANCELLED").expect(200);
    });
    return id as string;
  };
  return {
    near,
    riders,
    rider,
    customer,
    customers,
    restaurant,
    restaurants,
    create,
    change,
    ready,
  };
}
export function pay(
  order_id: string,
  id = randomUUID() as string,
  amount = 100,
  t = Math.floor(Date.now() / 1000),
  secret = env.WEBHOOK_SECRET,
) {
  const raw = JSON.stringify({
    id,
    type: "payment.succeeded",
    data: { order_id, amount },
  });
  return api
    .post("/api/payments/webhook")
    .set("Content-Type", "application/json")
    .set(
      "X-Signature",
      "t=" +
        t +
        ",v1=" +
        createHmac("sha256", secret)
          .update(t + "." + raw)
          .digest("hex"),
    )
    .send(raw);
}
export const accept = (r: User, id: string) =>
  api
    .post("/api/riders/" + r.id + "/offers/" + id + "/accept")
    .set(auth(r.token));
export const ping = (r: User, near: object) =>
  api
    .post("/api/riders/" + r.id + "/location")
    .set(auth(r.token))
    .send(near);
export async function invariants() {
  const rows =
    await db.$queryRaw`SELECT id FROM riders r WHERE reserved+occupied>capacity OR reserved<>(SELECT count(*) FROM dispatch_offers WHERE rider_id=r.id AND status='PENDING') OR occupied<>(SELECT count(*) FROM assignments WHERE active AND rider_id=r.id)
 UNION ALL SELECT order_id FROM assignments WHERE active GROUP BY order_id HAVING count(*)>1
 UNION ALL SELECT order_id FROM dispatch_offers WHERE accepted>=expires
 UNION ALL SELECT customer_id FROM idempotency_keys GROUP BY customer_id,key HAVING count(*)>1
 UNION ALL SELECT id FROM orders o WHERE NOT EXISTS (SELECT FROM idempotency_keys k WHERE k.order_id=o.id)`;
  expect(rows).toEqual([]);
}
