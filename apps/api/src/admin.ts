import type { Express } from "express";
import { z } from "zod";
import { db, env, redis, queue, check } from "./core.js";
import { credentials, password } from "./auth.js";
import { point } from "./core.js";
import { allow } from "./auth.js";
import { snapshot, streams } from "./tracking.js";
import { evidence } from "./support.js";
import { simulation } from "./simulation.js";

async function fleet() {
  const riders = await db.rider.findMany();
  const assigned = await db.assignment.findMany({ where: { active: true } });
  if (!riders.length) return [];
  const ids = riders.map((r) => r.id);
  const positions = await redis.mget(...ids.map((id) => "pos:" + id));
  const times = await redis.zmscore("seen", ...ids);
  return riders.map((r, i) => {
    const available = positions[i] ? r.capacity - r.reserved - r.occupied : 0;
    return {
      ...r,
      position: positions[i] ? JSON.parse(positions[i]) : null,
      available,
      status: positions[i] ? (available ? "AVAILABLE" : "BUSY") : "OFFLINE",
      last_seen: times[i] ? new Date(Number(times[i])) : null,
      assignments: assigned
        .filter((a) => a.rider_id === r.id)
        .map((a) => a.order_id),
    };
  });
}
export const simInput = z.strictObject({
  orders: z.int().min(1).max(300),
  riders: z.int().min(1).max(100),
  ignore: z.number().min(0).max(1).default(0),
});
let running: ReturnType<typeof simulation> | undefined;
let report: unknown = null;
export const provision = z.discriminatedUnion("role", [
  credentials.extend({
    role: z.literal("RIDER"),
    capacity: z.int().min(1).max(20),
  }),
  credentials.extend({ role: z.literal("RESTAURANT"), location: point }),
]);
export function admin(app: Express) {
  app.use("/api/admin", allow("ADMIN"));
  app.post("/api/admin/accounts", async (req, res) => {
    const input = provision.parse(req.body);
    const encrypted = await password(input.password);
    const user = await db.$transaction(async (tx) => {
      const { id, role } = await tx.user.create({
        data: { role: input.role, email: input.email, password: encrypted },
      });
      if (input.role === "RIDER")
        await tx.rider.create({ data: { id, capacity: input.capacity } });
      else await tx.restaurant.create({ data: { id, ...input.location } });
      return { id, role };
    });
    res.json(user);
  });
  app.get("/api/admin/riders", async (req, res) => {
    res.json(await fleet());
  });
  app.get("/api/admin/orders", async (req, res) => {
    const orders = await db.order.findMany({
      orderBy: { created: "desc" },
      take: 300,
    });
    const ids = orders.map((o) => o.id);
    const history = await db.history.findMany({
      where: { order_id: { in: ids } },
      orderBy: { created: "asc" },
    });
    const restaurants = await db.restaurant.findMany({
      where: { id: { in: orders.map((o) => o.restaurant_id) } },
    });
    const assignments = await db.assignment.findMany({
      where: { order_id: { in: ids } },
    });
    const payments = await db.payment.findMany({
      where: { order_id: { in: ids } },
    });
    const result = [];
    for (const o of orders) {
      const a = assignments.find((a) => a.order_id === o.id);
      const live = a?.active ? await snapshot(o.id, req.actor) : null;
      result.push({
        ...o,
        payment: payments.find((p) => p.order_id === o.id) ?? null,
        restaurant: restaurants.find((r) => r.id === o.restaurant_id),
        rider_id: a?.rider_id,
        eta_minutes: live?.eta_minutes ?? (o.status === "DELIVERED" ? 0 : null),
        history: history.filter((h) => h.order_id === o.id),
      });
    }
    res.json(result);
  });
  app.get("/api/admin/dispatch", async (req, res) => {
    const offers =
      await db.$queryRaw`SELECT d.*,o.attempts,extract(epoch FROM d.accepted-o.ready_at)*1000 AS latency_ms FROM dispatch_offers d JOIN orders o ON d.order_id=o.id ORDER BY d.created DESC LIMIT 300`;
    res.json({
      offers,
      queue: await queue.getJobCounts(),
      zones: JSON.parse((await redis.get("zones")) ?? "{}"),
    });
  });
  app.get("/api/admin/delays", async (req, res) => {
    res.json(await db.incident.groupBy({ by: ["reason"], _count: true }));
  });
  app.get("/api/admin/stats", async (req, res) => {
    const riders = await fleet();
    const [counts] = await db.$queryRaw<
      Record<string, number>[]
    >`SELECT count(*)::int total,count(*) filter(where status='DELIVERED')::int delivered,
 count(*) filter(where created>now()-interval '1 minute')::int per_minute,
 count(*) filter(where status='READY' and not exists(select from assignments a where a.order_id=o.id))::int waiting,
 count(*) filter(where ready_at is not null)::int ready FROM orders o`;
    const [offers] = await db.$queryRaw<
      Record<string, number>[]
    >`SELECT count(*)::int offers,count(*) filter(where d.status='EXPIRED')::int expired,count(d.accepted)::int assigned,avg(extract(epoch from d.accepted-o.ready_at))::float latency FROM dispatch_offers d JOIN orders o ON o.id=d.order_id`;
    const open = await db.order.findMany({
      where: { status: { in: ["ACCEPTED", "READY", "PICKED_UP"] } },
      take: 300,
      orderBy: { created: "asc" },
    });
    const etas: number[] = [];
    let delayed = 0;
    for (const row of open) {
      const o = await snapshot(row.id, req.actor);
      if (o.eta_minutes !== null) etas.push(o.eta_minutes);
      if ((await evidence(o)) !== "NO_DELAY") delayed++;
    }
    res.json({
      ...counts,
      ...offers,
      delayed,
      eta: etas.length ? etas.reduce((a, b) => a + b, 0) / etas.length : null,
      active: riders.reduce((n, r) => n + r.occupied, 0),
      online: riders.filter((r) => r.position).length,
      available: riders.reduce((n, r) => n + r.available, 0),
      streams,
      backlog: await queue.getWaitingCount(),
      signature_failures: Number(await redis.get("signature_failures")),
    });
  });
  app.get("/api/admin/simulator", (req, res) => {
    res.json({ running: !!running, stats: running?.stats ?? report });
  });
  app.post("/api/admin/simulator", async (req, res) => {
    check(env.ENABLE_EVAL_ENDPOINTS, 404, "NOT_FOUND");
    check(!running, 409, "SIMULATION_ACTIVE");
    const { orders, riders, ignore } = simInput.parse(req.body);
    running = simulation(
      orders,
      riders,
      false,
      ignore,
      "http://127.0.0.1:" + env.PORT,
    );
    void running
      .run()
      .then((r) => {
        report = r;
      })
      .catch(() => {
        report = { error: "Simulation failed" };
      })
      .finally(() => {
        running = undefined;
      });
    res.status(202).json({ started: true });
  });
  app.delete("/api/admin/simulator", (req, res) => {
    running?.stop();
    res.json({ stopping: true });
  });
}
