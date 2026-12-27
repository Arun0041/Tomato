import { it, expect, vi } from "vitest";
import { api, setup, auth, accept } from "../helpers.js";
import { env, db } from "../../src/core.js";
import { dispatch } from "../../src/dispatch.js";
import { createServer } from "node:http";
import { once } from "node:events";
it("serves the contract and gates evaluation", async () => {
  const { body } = await api.get("/docs/openapi.json").expect(200);
  expect(
    body.paths["/api/orders/{id}/track"].get.responses["200"].content[
      "text/event-stream"
    ],
  ).toBeTruthy();
  const previous = env.ENABLE_EVAL_ENDPOINTS;
  try {
    env.ENABLE_EVAL_ENDPOINTS = false;
    await api.post("/api/eval/actors").send({}).expect(404);
  } finally {
    env.ENABLE_EVAL_ENDPOINTS = previous;
  }
});
it("protects admin routes and only allows owner cancellation", async () => {
  const { customer, customers, create, change } = await setup();
  const {
    body: { id },
  } = await create().expect(201);
  await api.get("/api/admin/riders").set(auth(customer.token)).expect(403);
  await change(id, "CANCELLED", customers[1]).expect(403);
  await change(id, "CANCELLED", customer).expect(200);
  await change(id, "ACCEPTED").expect(409);
});
it("holds two compatible commitments and frees both slots", async () => {
  const { rider, ready, change } = await setup(1, 2);
  const ids = await Promise.all([ready(), ready()]);
  for (const order_id of ids) {
    await dispatch(order_id);
    // A simultaneous worker can skip the locked rider and enqueue a retry.
    const o = await vi.waitFor(
      () => db.offer.findFirstOrThrow({ where: { order_id } }),
      { timeout: 8000, interval: 100 },
    );
    expect(o.expires.getTime() - o.created.getTime()).toBe(
      env.OFFER_TIMEOUT_SECONDS * 1000,
    );
    await accept(rider, o.id).expect(200);
  }
  const read = () => db.rider.findUniqueOrThrow({ where: { id: rider.id } });
  expect((await read()).occupied).toBe(2);
  for (const id of ids) await change(id, "CANCELLED").expect(200);
  expect((await read()).occupied).toBe(0);
});
it("executes a scoped tool and refuses invented model text", async () => {
  const { create, customer } = await setup();
  const {
    body: { id },
  } = await create().expect(201);
  const original = { AI_API_KEY: env.AI_API_KEY, AI_BASE_URL: env.AI_BASE_URL };
  let calls = 0;
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    calls++;
    const message =
      body.tool_choice === "required"
        ? {
            role: "assistant",
            tool_calls: [
              {
                id: "call1",
                type: "function",
                function: { name: "get_payment_status", arguments: "{}" },
              },
            ],
          }
        : {
            role: "assistant",
            content:
              calls === 2 && body.messages.at(-1).content === "false"
                ? "payment"
                : "Order DELIVERED",
          };
    res.end(JSON.stringify({ choices: [{ message }] }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  try {
    env.AI_API_KEY = "fixture";
    env.AI_BASE_URL = "http://127.0.0.1:" + addr.port;
    const ask = () =>
      api
        .post("/api/support/ask")
        .set(auth(customer.token))
        .send({ order_id: id, question: "Did I pay?" })
        .expect(200);
    expect((await ask()).body).toMatchObject({
      source: "ai_tools",
      tools: ["get_payment_status"],
    });
    const result = await ask();
    expect(result.body.source).toBe("order_data");
    expect(result.body.answer).not.toContain("DELIVERED");
  } finally {
    Object.assign(env, original);
    server.close();
  }
});

it("takes a simulated rider out of dispatch immediately, then restores availability on ping", async () => {
  const { rider, customer, near } = await setup(1);
  const url = "/api/riders/" + rider.id;
  await api
    .post(url + "/offline")
    .set(auth(customer.token))
    .expect(403);
  await api
    .post(url + "/offline")
    .set(auth(rider.token))
    .expect(200);
  const { position } = await import("../../src/dispatch.js");
  expect(await position(rider.id)).toBeNull();
  await api
    .post(url + "/location")
    .set(auth(rider.token))
    .send(near)
    .expect(200);
  expect(await position(rider.id)).toEqual(near);
});
