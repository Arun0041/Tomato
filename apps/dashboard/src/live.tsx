import React, { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
export type Point = { lat: number; lng: number };
export type Order = Point & {
  id: string;
  restaurant: Point & { id: string };
  status: string;
  customer_id: string;
  restaurant_id: string;
  payment: { amount: number; created: string } | null;
  rider_id?: string;
  eta_minutes: number | null;
  created: string;
  paid: boolean;
  total: number;
  history: { status: string; created: string }[];
};
export type Rider = {
  id: string;
  position: Point | null;
  status: string;
  capacity: number;
  occupied: number;
  reserved: number;
  available: number;
  assignments: string[];
  last_seen: string;
};
export function Live({
  orders,
  riders,
  id,
  token,
  demo,
}: {
  orders: Order[];
  riders: Rider[];
  id: string;
  token: string;
  demo: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const [latest, update] = useState<{
    id: string;
    status: string;
    rider: (Point & { id: string }) | null;
    eta_minutes: number | null;
  }>();
  const [feed, setFeed] = useState<string[]>([]);
  useEffect(() => {
    if (!container.current) return;
    const m = L.map(container.current).setView(
      orders[0]?.restaurant ?? [31.256, 75.705],
      14,
    );
    map.current = m;
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors",
    }).addTo(m);
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    if (!map.current) return;
    const group = L.layerGroup().addTo(map.current);
    function dot(p: Point, color: string, label: string) {
      L.circleMarker(p, {
        radius: 6,
        color: "white",
        weight: 2,
        fillColor: color,
        fillOpacity: 1,
      })
        .bindTooltip(label)
        .addTo(group);
    }
    for (const r of riders)
      if (r.position)
        dot(
          latest?.id === id && latest.rider?.id === r.id
            ? latest.rider
            : r.position,
          r.available ? "#13875e" : "#e99515",
          "Rider " + r.id,
        );
    for (const o of orders) {
      if (o.id !== id && ["CANCELLED", "DELIVERED"].includes(o.status))
        continue;
      dot(o.restaurant, "#ed4634", "Restaurant " + o.restaurant.id);
      dot(o, "#3846b9", "Customer " + o.customer_id);
      const active = latest?.id === o.id ? latest : o;
      if (["DELIVERED", "CANCELLED"].includes(active.status)) continue;
      const p =
        "rider" in active
          ? active.rider
          : riders.find((r) => r.id === o.rider_id)?.position;
      if (p)
        L.polyline(active.status === "READY" ? [p, o.restaurant, o] : [p, o], {
          dashArray: "4 6",
          weight: 2,
        })
          .bindTooltip("Approximate route")
          .addTo(group);
    }
    return () => {
      group.remove();
    };
  }, [orders, riders, id, latest]);
  useEffect(() => {
    if (!id) return;
    setFeed([]);
    update(undefined);
    let centered = false;
    const controller = new AbortController();
    const { signal } = controller;
    async function connect() {
      while (!signal.aborted) {
        try {
          const r = await fetch(
            (demo ? "/demo/api/orders/" : "/api/orders/") + id + "/track",
            {
              headers: demo ? {} : { Authorization: "Bearer " + token },
              signal,
            },
          );
          if (!r.ok) throw Error();
          const reader = r
            .body!.pipeThrough(new TextDecoderStream())
            .getReader();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunks = (buffer + value).split("\n\n");
            buffer = chunks.pop()!;
            for (const chunk of chunks) {
              const raw = chunk.split("data: ")[1];
              if (!raw) continue;
              const data = JSON.parse(raw);
              if (signal.aborted) return;
              update(data);
              if (!centered) {
                map.current?.panTo(data.rider ?? data.restaurant);
                centered = true;
              }
              setFeed((old) => [
                new Date(data.timestamp).toLocaleTimeString() +
                  " · " +
                  chunk.split("\n")[0].slice(7) +
                  " · " +
                  data.status +
                  " · ETA " +
                  (data.eta_minutes ?? "—") +
                  " min",
                ...old.slice(0, 6),
              ]);
            }
          }
        } catch {
          if (signal.aborted) return;
          setFeed(["Reconnecting…"]);
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    void connect();
    return () => controller.abort();
  }, [id, token, demo]);
  return (
    <>
      {latest?.id === id && (
        <p>
          {latest.status} · Rider {latest.rider?.id.slice(0, 8) ?? "—"} · ETA{" "}
          {latest.eta_minutes ?? "—"} min
        </p>
      )}
      <div className="h-96 rounded-xl" ref={container} />
      <p>
        Green available · Amber busy · Red restaurant · Blue customer · Dashed
        routes are approximate
      </p>
      {feed.map((e, i) => (
        <p key={i}>{e}</p>
      ))}
    </>
  );
}
