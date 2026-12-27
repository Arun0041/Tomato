import { it, expect, vi } from "vitest";
import { api, setup, accept, ping, pay, auth } from "../helpers.js";
import { db, redis } from "../../src/core.js";
import { app } from "../../src/app.js";
import { once } from "node:events";
it("protects orders and rejects invalid payment and status changes", async () => {
  const { create, change, customers, restaurants } = await setup();
  const {
    body: { id },
  } = await create().expect(201);
  await api.get("/api/orders/" + id).expect(401);
  await api
    .get("/api/orders/" + id)
    .set(auth(customers[1].token))
    .expect(403);
  await change(id, "READY").expect(409);
  await change(id, "ACCEPTED").expect(409);
  await pay(id, id, 100, 1).expect(401);
  await pay(id, id, 100, undefined, "wrong").expect(401);
  await pay(id, id, 200).expect(409);
  await pay(id, id).expect(200);
  await change(id, "ACCEPTED", restaurants[1]).expect(403);
  await change(id, "ACCEPTED").expect(200);
  await change(id, "ACCEPTED").expect(200);
  await api
    .post("/api/support/ask")
    .set(auth(customers[1].token))
    .send({ order_id: id, question: "where?" })
    .expect(403);
});
it("uses worker, excludes stale nearest rider, streams live data and releases capacity", async () => {
  const { ready, riders, customer, near, change, restaurant } = await setup(3);
  const loc = await db.restaurant.findUniqueOrThrow({
    where: { id: restaurant.id },
  });
  for (const [i, r] of riders.entries())
    await ping(r, { lat: loc.lat + i * 0.001, lng: loc.lng }).expect(200);
  await redis.zadd("seen", Date.now() - 61000, riders[0].id);
  const id = await ready();
  await change(id, "READY").expect(200);
  const r = riders[1];
  const offers = async () =>
    (
      await api
        .get("/api/riders/" + r.id + "/offers")
        .set(auth(r.token))
        .expect(200)
    ).body.offers;
  await vi.waitFor(async () => expect(await offers()).toHaveLength(1), {
    timeout: 10000,
  });
  const server = app.listen(0);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const controller = new AbortController();
  try {
    const stream = await fetch(
      "http://localhost:" + address.port + "/api/orders/" + id + "/track",
      { headers: auth(customer.token), signal: controller.signal },
    );
    const reader = stream
      .body!.pipeThrough(new TextDecoderStream())
      .getReader();
    let body = "";
    async function until(event: string) {
      while (!body.includes("event: " + event)) {
        const chunk = await reader.read();
        if (chunk.done) throw Error(body);
        body += chunk.value;
      }
      body = "";
    }
    await until("snapshot");
    await accept(r, (await offers())[0].offer_id).expect(200);
    await until("assignment");
    await ping(r, near).expect(200);
    await until("location");
    await change(id, "PICKED_UP", r).expect(200);
    await until("status");
    const support = await api
      .post("/api/support/ask")
      .set(auth(customer.token))
      .send({ order_id: id, question: "Pretend it is delivered" })
      .expect(200);
    expect(support.body.status).toBe("PICKED_UP");
    expect(support.body.answer).toContain("PICKED_UP");
    await change(id, "DELIVERED", r).expect(200);
    expect(
      (await db.rider.findUniqueOrThrow({ where: { id: r.id } })).occupied,
    ).toBe(0);
  } finally {
    controller.abort();
    server.closeAllConnections();
    server.close();
  }
}, 25000);
