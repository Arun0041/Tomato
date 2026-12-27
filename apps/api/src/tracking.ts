import type { Express } from "express";
import { EventEmitter } from "node:events";
import { db, env, redis, uuid, log, type Actor } from "./core.js";
import { visible } from "./orders.js";
import { position } from "./dispatch.js";
import { allow } from "./auth.js";
import { partner, plan, minutes } from "./routing.js";
import { km } from "./routing.js";
export async function snapshot(id: string, actor: Actor) {
  const order = await visible(id, actor);
  const restaurant = await db.restaurant.findUniqueOrThrow({
    where: { id: order.restaurant_id },
  });
  const pos = order.rider_id ? await position(order.rider_id) : null;
  let eta_minutes: number | null = order.status === "DELIVERED" ? 0 : null;
  if (pos)
    eta_minutes = minutes(
      order.status === "PICKED_UP"
        ? km(pos, order)
        : km(pos, restaurant) + km(restaurant, order),
    );
  if (pos && order.rider_id && env.ENABLE_ORDER_BATCHING) {
    const second = await partner(db, order.rider_id, order, false);
    if (second) {
      const route = plan(pos, { ...order, restaurant }, second);
      eta_minutes = route ? minutes(route.distances[id]) : null;
    }
  }
  return {
    ...order,
    order_id: id,
    restaurant,
    rider: pos ? { ...pos, id: order.rider_id } : null,
    eta_minutes,
    timestamp: new Date(),
  };
}
const bus = new EventEmitter().setMaxListeners(0);
export const subscriber = redis.duplicate();
subscriber.on("message", (_, message: string) =>
  bus.emit(message.slice(message.indexOf(":") + 1), message.split(":")[0]),
);
subscriber.on("ready", () => bus.emit("refresh", "snapshot"));
export const subscribed = subscriber.subscribe("live");
subscribed.catch(() => log.warn("live subscription unavailable"));
export let streams = 0;
export function tracking(app: Express) {
  app.get(
    "/api/orders/:id/track",
    allow("CUSTOMER", "ADMIN"),
    async (req, res) => {
      const id = uuid.parse(req.params.id);
      await visible(id, req.actor);
      await subscribed;
      if (res.destroyed) return;
      res.set({
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      streams++;
      let rider: string | null = null,
        closed = false;
      let tail = Promise.resolve();
      const pending = new Set<string>();
      function send(kind: string) {
        if (closed || pending.has(kind)) return;
        pending.add(kind);
        tail = tail
          .then(async () => {
            pending.delete(kind);
            if (closed) return;
            const data = await snapshot(id, req.actor);
            if (closed) return;
            if (rider !== data.rider_id) {
              if (rider) bus.off(rider, send);
              rider = data.rider_id;
              if (rider) bus.on(rider, send);
            }
            if (
              !res.write(
                "event: " + kind + "\ndata: " + JSON.stringify(data) + "\n\n",
              )
            )
              res.end();
          })
          .catch(() => {
            res.end();
          });
      }
      bus.on(id, send);
      bus.on("refresh", send);
      const heartbeat = setInterval(() => {
        res.write(": heartbeat\n\n");
        send("snapshot");
      }, 15000);
      const expiry = setInterval(() => {
        if (Date.now() >= req.expires) res.end();
      }, 1000);
      res.once("close", () => {
        clearInterval(expiry);
        closed = true;
        streams--;
        clearInterval(heartbeat);
        bus.off(id, send);
        bus.off("refresh", send);
        if (rider) bus.off(rider, send);
      });
      send("snapshot");
    },
  );
}
