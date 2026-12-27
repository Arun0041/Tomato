import { env, type Tx } from "./core.js";
import type { Order } from "@prisma/client";
export type Point = { lat: number; lng: number };
export function km(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
export const minutes = (distance: number) =>
  Math.ceil((distance * env.ROAD_FACTOR * 60) / env.SPEED_KMH);
type Trip = Point & { id: string; status: string; restaurant: Point };
function stops(o: Trip) {
  const drop = { point: o as Point, drop: o.id };
  return o.status === "PICKED_UP"
    ? [drop]
    : [{ point: o.restaurant, drop: "" }, drop];
}
type Stop = ReturnType<typeof stops>[number];
function merge(a: Stop[], b: Stop[]): Stop[][] {
  if (!a.length || !b.length) return [[...a, ...b]];
  return [
    ...merge(a.slice(1), b).map((t) => [a[0], ...t]),
    ...merge(a, b.slice(1)).map((t) => [b[0], ...t]),
  ];
}
function route(start: Point, path: Stop[]) {
  const distances: Record<string, number> = {};
  let total = 0;
  for (const stop of path) {
    total += km(start, stop.point);
    start = stop.point;
    if (stop.drop) distances[stop.drop] = total;
  }
  return { distances, total };
}
export function plan(start: Point, a: Trip, b: Trip) {
  const x = stops(a),
    y = stops(b),
    max = env.MAX_BATCH_DETOUR_KM;
  if (km(a.restaurant, b.restaurant) > max || km(a, b) > max * 1.5) return;
  const directA = route(start, x).total,
    directB = route(start, y).total;
  return merge(x, y)
    .map((path) => route(start, path))
    .filter(
      (r) =>
        r.distances[a.id] <= directA + max &&
        r.distances[b.id] <= directB + max,
    )
    .sort((a, b) => a.total - b.total)[0];
}
export async function partner(
  tx: Tx,
  rider_id: string,
  order: Order,
  includeOffers: boolean,
) {
  const assignments = await tx.assignment.findMany({
    where: { rider_id, active: true },
  });
  const offers = includeOffers
    ? await tx.offer.findMany({ where: { rider_id, status: "PENDING" } })
    : [];
  const other = [...assignments, ...offers].find(
    (a) => a.order_id !== order.id,
  );
  if (!other) return;
  const second = await tx.order.findUniqueOrThrow({
    where: { id: other.order_id },
  });
  const restaurant = await tx.restaurant.findUniqueOrThrow({
    where: { id: second.restaurant_id },
  });
  return { ...second, restaurant };
}
