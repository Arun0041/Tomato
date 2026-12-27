import { db, redis } from "./core.js";
import type { Point } from "./routing.js";
export const zone = (p: Point) =>
  Math.floor(p.lat * 50) + "," + Math.floor(p.lng * 50);
export async function refresh() {
  const orders = await db.$queryRaw<
    (Point & { ready_at: Date })[]
  >`SELECT r.lat,r.lng,o.ready_at FROM orders o JOIN restaurants r ON r.id=o.restaurant_id WHERE o.status='READY' AND NOT EXISTS(SELECT FROM assignments a WHERE a.order_id=o.id) ORDER BY o.ready_at`;
  const zones: Record<
    string,
    {
      demand: number;
      slots: number;
      oldest: Date | null;
      ratio: number | null;
      high: boolean;
    }
  > = {};
  const get = (p: Point) =>
    (zones[zone(p)] ??= {
      demand: 0,
      slots: 0,
      oldest: null,
      ratio: 0,
      high: false,
    });
  for (const o of orders) {
    const z = get(o);
    z.demand++;
    z.oldest ??= o.ready_at;
  }
  const ids = await redis.zrange("seen", 0, -1);
  if (ids.length) {
    const positions = await redis.mget(...ids.map((id) => "pos:" + id));
    const riders = await db.rider.findMany({ where: { id: { in: ids } } });
    const byId = new Map(riders.map((r) => [r.id, r]));
    positions.forEach((p, i) => {
      const r = byId.get(ids[i]);
      if (p && r)
        get(JSON.parse(p)).slots += r.capacity - r.reserved - r.occupied;
    });
  }
  for (const z of Object.values(zones)) {
    z.ratio = z.slots ? z.demand / z.slots : null;
    z.high = z.demand > z.slots;
  }
  await redis.set("zones", JSON.stringify(zones), "EX", 20);
}
