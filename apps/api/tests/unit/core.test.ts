import { it, expect, afterAll } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { normalize, legal } from "../../src/orders.js";
import { verify } from "../../src/payments.js";
import { close, env } from "../../src/core.js";
afterAll(close);
it("allows only forward edges and early cancellations", () => {
  expect(legal("READY", "PICKED_UP")).toBe(true);
  expect(legal("PICKED_UP", "CANCELLED")).toBe(false);
  expect(legal("PLACED", "READY")).toBe(false);
  expect(legal("ACCEPTED", "CANCELLED")).toBe(true);
});
it("normalizes aliases and checks totals", () => {
  const body = {
    restaurantId: randomUUID(),
    deliveryLocation: { lat: 1, lng: 2 },
    items: [{ name: "A", quantity: 3, price: 15 }],
  };
  expect(normalize(body).total).toBe(45);
  expect(() => normalize({ ...body, total: 3 })).toThrow();
  expect(() =>
    normalize({ ...body, restaurant_id: body.restaurantId }),
  ).toThrow();
});
it("binds raw bytes and timestamp", () => {
  const raw = Buffer.from('{ "id":1 }');
  function signed(t: number) {
    return (
      "t=" +
      t +
      ",v1=" +
      createHmac("sha256", env.WEBHOOK_SECRET)
        .update(t + ".")
        .update(raw)
        .digest("hex")
    );
  }
  const now = Math.floor(Date.now() / 1000);
  expect(verify(raw, signed(now))).toBe(true);
  expect(verify(Buffer.from("{}"), signed(now))).toBe(false);
  for (const t of [now - 400, now + 400])
    expect(verify(raw, signed(t))).toBe(false);
});
