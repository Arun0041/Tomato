import { it, expect, afterEach } from "vitest";
import { setup, accept, pay, invariants } from "../helpers.js";
import { dispatch } from "../../src/dispatch.js";
import { db } from "../../src/core.js";
afterEach(invariants);
it("serializes 200 concurrent creates and simultaneous webhooks", async () => {
  const { create } = await setup();
  const responses = await Promise.all(
    Array.from({ length: 200 }, () => create("same")),
  );
  expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
  expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
  const id = responses[0].body.id;
  await create("same", 150).expect(409);
  const payments = await Promise.all(
    Array.from({ length: 15 }, () => pay(id, id).expect(200)),
  );
  expect(payments.filter((r) => !r.body.duplicate)).toHaveLength(1);
  await pay(id, id, 140).expect(409);
}, 60000);
it("competing dispatches, wrong rider and simultaneous acceptances", async () => {
  const { ready, riders } = await setup();
  const order_id = await ready();
  await Promise.all(Array.from({ length: 12 }, () => dispatch(order_id)));
  const offers = await db.offer.findMany({ where: { order_id } });
  expect(offers).toHaveLength(1);
  const { id, rider_id } = offers[0];
  await accept(
    riders.find((r) => r.id !== rider_id)!,
    id,
  ).expect(403);
  const winner = riders.find((r) => r.id === rider_id)!;
  const results = await Promise.all(
    Array.from({ length: 10 }, () => accept(winner, id)),
  );
  expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  expect(results.filter((r) => r.status === 409)).toHaveLength(9);
});
it("reserves one remaining slot and races cancellation", async () => {
  const { ready, rider, change } = await setup(1);
  const ids = await Promise.all([ready(), ready(), ready()]);
  await Promise.all(ids.map(dispatch));
  const offers = await db.offer.findMany({ where: { rider_id: rider.id } });
  expect(offers).toHaveLength(1);
  const o = offers[0];
  await Promise.all([
    change(o.order_id, "CANCELLED").expect(200),
    accept(rider, o.id),
  ]);
  for (const id of ids) await change(id, "CANCELLED").expect(200);
  expect(await db.rider.findUnique({ where: { id: rider.id } })).toMatchObject({
    occupied: 0,
    reserved: 0,
  });
});
it("rejects late acceptance racing expiration and rotates rider", async () => {
  const { ready, riders } = await setup();
  const order_id = await ready();
  await dispatch(order_id);
  const o = await db.offer.findFirstOrThrow({ where: { order_id } });
  await db.offer.update({
    where: { id: o.id },
    data: { expires: new Date(Date.now() - 1000) },
  });
  const [response] = await Promise.all([
    accept(
      riders.find((r) => r.id === o.rider_id)!,
      o.id,
    ),
    dispatch(order_id),
  ]);
  expect(response.body.error.code).toBe("OFFER_EXPIRED");
  await dispatch(order_id);
  expect(
    (
      await db.offer.findFirstOrThrow({
        where: { order_id, status: "PENDING" },
      })
    ).rider_id,
  ).not.toBe(o.rider_id);
});
