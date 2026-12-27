import { it, expect, afterAll } from "vitest";
import { km, minutes, plan } from "../../src/routing.js";
import { classify } from "../../src/support.js";
import { close } from "../../src/core.js";
import { subscribed, subscriber } from "../../src/tracking.js";
afterAll(async () => {
  await subscribed;
  await subscriber.quit();
  await close();
});
const origin = { lat: 0, lng: 0 };
it("computes distances and rounds ETA up", () => {
  expect(km(origin, { lat: 1, lng: 0 })).toBeCloseTo(111.195, 2);
  expect(minutes(0)).toBe(0);
  expect(minutes(0.01)).toBe(1);
});
it("uses pickup before drop and rejects long detours", () => {
  const a = {
    id: "a",
    status: "READY",
    lat: 0.002,
    lng: 0,
    restaurant: origin,
  };
  const b = { ...a, id: "b", lat: 0.004 };
  const path = plan(origin, a, b)!;
  expect(path.distances.a).toBeLessThan(path.distances.b);
  expect(plan(origin, a, { ...b, lng: 1 })).toBeUndefined();
});
it("requires evidence to explain dispatch delays", () => {
  const o = {
    status: "READY",
    paid: true,
    updated: new Date(),
    attempts: 0,
  } as Parameters<typeof classify>[0];
  expect(classify(o, false)).toBe("NO_DELAY");
  expect(classify(o, true)).toBe("OFFER_TIMEOUT");
  expect(classify({ ...o, rider_id: "a" }, false)).toBe("RIDER_OFFLINE");
  expect(classify({ ...o, paid: false }, false)).toBe("PAYMENT_PENDING");
});
