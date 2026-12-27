import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { db, env } from "./core.js";
type Actor = { token: string; id: string };
type Offer = { offer_id: string; order_id: string };
export function signed(order_id: string, amount: number) {
  const body = JSON.stringify({
    id: randomUUID(),
    type: "payment.succeeded",
    data: { order_id, amount },
  });
  const t = Math.floor(Date.now() / 1000);
  return {
    body,
    signature:
      "t=" +
      t +
      ",v1=" +
      createHmac("sha256", env.WEBHOOK_SECRET)
        .update(t + "." + body)
        .digest("hex"),
  };
}
export const base = process.env.API_URL || "http://localhost:" + env.PORT;
export function simulation(
  orders = 200,
  riders = 100,
  benchmark = false,
  ignore = 0.025,
  origin = base,
) {
  const stats = {
    created: 0,
    assigned: 0,
    delivered: 0,
    cancelled: 0,
    requests: 0,
    errors: 0,
    idempotencyViolations: 0,
    duplicateAssignments: 0,
    capacityViolations: 0,
    finished: false,
  };
  let stopped = false,
    interrupted = false;
  const owners = new Map<string, { customer: Actor; restaurant: Actor }>();
  const ids = new Set<string>(),
    assigned = new Set<string>(),
    ignored = new Set<string>(),
    active = new Map<string, number>();
  const tasks = new Set<Promise<void>>();
  function spawn(fn: () => Promise<void>) {
    const job = fn()
      .catch(() => {})
      .finally(() => tasks.delete(job));
    tasks.add(job);
  }
  async function call<T = unknown>(
    url: string,
    actor?: Actor,
    data?: object,
    key?: string,
    payment?: ReturnType<typeof signed>,
  ): Promise<T> {
    stats.requests++;
    try {
      const r = await fetch(origin + "/api/" + url, {
        method: data || payment ? "POST" : "GET",
        signal: AbortSignal.timeout(20000),
        headers: {
          "Content-Type": "application/json",
          ...(actor ? { Authorization: "Bearer " + actor.token } : {}),
          ...(key ? { "Idempotency-Key": key } : {}),
          ...(payment ? { "X-Signature": payment.signature } : {}),
        },
        body: payment?.body ?? JSON.stringify(data),
      });
      if (!r.ok) throw Error(url + " returned " + r.status);
      return await r.json();
    } catch (e) {
      stats.errors++;
      throw e;
    }
  }
  async function run() {
    const near = { lat: 31.256, lng: 75.705 };
    const actors = await call<Record<string, Actor[]>>(
      "eval/actors",
      undefined,
      { customers: 40, restaurants: 10, riders, rider_capacity: 2, near },
    );
    const start = Date.now();
    const status = (id: string, status: string, a: Actor) =>
      call("orders/" + id + "/status", a, { status });
    async function create(i: number) {
      const c = actors.customers[i % 40],
        r = actors.restaurants[i % 10],
        key = randomUUID();
      const body = {
        restaurant_id: r.id,
        delivery_location: {
          lat: near.lat + Math.random() * 0.008,
          lng: near.lng + Math.random() * 0.008,
        },
        total: 300,
      };
      const post = () => call<{ id: string }>("orders", c, body, key);
      const { id } = await post();
      stats.created++;
      ids.add(id);
      owners.set(id, { customer: c, restaurant: r });
      if ((await post()).id !== id) stats.idempotencyViolations++;
      await call(
        "payments/webhook",
        undefined,
        undefined,
        undefined,
        signed(id, 300),
      );
      await status(id, "ACCEPTED", r);
      if (benchmark && i % 47 === 0) {
        await status(id, "CANCELLED", r);
        stats.cancelled++;
        return;
      }
      await status(id, "READY", r);
    }
    async function deliver(r: Actor, offer: Offer) {
      const id = offer.order_id;
      await wait(benchmark ? Math.random() * 1200 : 100);
      if (stopped) return;
      await call(
        "riders/" + r.id + "/offers/" + offer.offer_id + "/accept",
        r,
        {},
      );
      if (assigned.has(id)) stats.duplicateAssignments++;
      assigned.add(id);
      stats.assigned++;
      const busy = (active.get(r.id) ?? 0) + 1;
      active.set(r.id, busy);
      if (busy > 2) stats.capacityViolations++;
      await wait(1200);
      await status(id, "PICKED_UP", r);
      await wait(2800);
      await status(id, "DELIVERED", r);
      active.set(r.id, active.get(r.id)! - 1);
      stats.delivered++;
    }
    const handled = new Set<string>();
    async function poll(r: Actor, index: number) {
      if (benchmark && index < 3) return;
      let last = start;
      await wait(Math.random() * 900);
      while (!stopped) {
        try {
          if (Date.now() - last >= 4900) {
            const angle = index + (Date.now() - start) / 30000;
            await call("riders/" + r.id + "/location", r, {
              lat: near.lat + 0.004 * Math.cos(angle),
              lng: near.lng + 0.004 * Math.sin(angle),
            });
            last = Date.now();
          }
          const { offers } = await call<{ offers: Offer[] }>(
            "riders/" + r.id + "/offers",
            r,
          );
          for (const offer of offers) {
            if (!ids.has(offer.order_id) || handled.has(offer.offer_id))
              continue;
            handled.add(offer.offer_id);
            if (Math.random() < ignore) ignored.add(offer.offer_id);
            else spawn(() => deliver(r, offer));
          }
        } catch {}
        await wait(950);
      }
    }
    const polling = actors.riders.map(poll);
    for (let i = 0; i < orders && !stopped; i++) {
      spawn(() => create(i));
      await wait(
        benchmark
          ? Math.max(0, start + ((i + 1) * 120000) / orders - Date.now())
          : 60,
      );
    }
    const end = Date.now() + 80000;
    while (
      !stopped &&
      Date.now() < end &&
      stats.delivered + stats.cancelled < orders
    )
      await wait(500);
    stopped = true;
    await Promise.all(polling);
    await Promise.all(tasks);
    const where = { order_id: { in: [...ids] } };
    // Finish accepted trips first, then withdraw this run's remaining orders through the regular API.
    await Promise.allSettled(
      actors.riders.map((r) => call("riders/" + r.id + "/offline", r, {})),
    );
    if (interrupted) {
      const open = await db.order.findMany({
        where: {
          id: { in: [...ids] },
          status: { in: ["PLACED", "ACCEPTED", "READY"] },
        },
      });
      for (const o of open) {
        const owner = owners.get(o.id)!;
        try {
          await status(
            o.id,
            "CANCELLED",
            o.status === "PLACED" ? owner.customer : owner.restaurant,
          );
          stats.cancelled++;
        } catch {
          /* call records errors */
        }
      }
    }
    const offers = await db.offer.findMany({ where });
    const data = await db.order.findMany({ where: { id: { in: [...ids] } } });
    const latency = offers
      .flatMap((o) =>
        o.accepted
          ? [
              o.accepted.getTime() -
                data.find((d) => d.id === o.order_id)!.ready_at!.getTime(),
            ]
          : [],
      )
      .sort((a, b) => a - b);
    stats.finished = true;
    return {
      ...stats,
      interrupted,
      unassigned: stats.created - stats.cancelled - stats.assigned,
      ignored: ignored.size,
      timeouts: offers.filter((o) => o.status === "EXPIRED").length,
      expiredAccepted: offers.filter(
        (o) => o.accepted && o.accepted >= o.expires,
      ).length,
      averageMs: latency.length
        ? Math.round(latency.reduce((a, b) => a + b, 0) / latency.length)
        : null,
      p95Ms: latency[Math.ceil(0.95 * latency.length) - 1] ?? null,
      errorRate: stats.errors / stats.requests,
    };
  }
  return {
    stats,
    stop() {
      interrupted = true;
      stopped = true;
    },
    run,
  };
}
