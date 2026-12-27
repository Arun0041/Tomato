import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  BarChart,
  Bar,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
} from "recharts";
import {
  Bike,
  Route,
  ChartColumn,
  Map,
  Package,
  CreditCard,
  Clock,
  MessagesSquare,
  Play,
  BookOpen,
  LogOut,
} from "lucide-react";
import { Live, type Rider, type Order } from "./live.js";
import "./style.css";
const nav = [
  "Overview",
  "Live operations",
  "Orders",
  "Riders",
  "Dispatch",
  "Payments",
  "Delay analytics",
  "AI support",
  "Simulator",
];
const icons = [
  ChartColumn,
  Map,
  Package,
  Bike,
  Route,
  CreditCard,
  Clock,
  MessagesSquare,
  Play,
];
type Row = Record<string, unknown>;
type Data = {
  stats: Record<string, number>;
  orders: Order[];
  riders: Rider[];
  delays: { reason: string; _count: number }[];
  dispatch: { offers: Row[]; queue: Row; zones: Record<string, Row> };
  simulator: { running: boolean; stats: Row | null };
};
function Table({ rows }: { rows: Row[] }) {
  if (!rows.length) return <p>No records yet</p>;
  return (
    <div className="overflow-auto max-h-[65vh]">
      <table>
        <thead>
          <tr>
            {Object.keys(rows[0]).map((k) => (
              <th key={k}>{k.replaceAll("_", " ")}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {Object.entries(r).map(([k, v]) => (
                <td key={k} title={String(v)}>
                  {React.isValidElement(v)
                    ? v
                    : typeof v === "string" && v.length === 36
                      ? v.slice(0, 8)
                      : String(v ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function App() {
  const [token, setToken] = useState(""),
    [error, setError] = useState(""),
    [data, setData] = useState<Data>(),
    [page, go] = useState(0),
    [query, search] = useState(""),
    [filter, setFilter] = useState(""),
    [selected, select] = useState(""),
    [answer, show] = useState(""),
    [question, ask] = useState("Where is my order?");
  async function api(
    path: string,
    body?: unknown,
    method = body ? "POST" : "GET",
  ) {
    const r = await fetch("/api/" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await r.json();
    if (!r.ok) throw Error(value.error.message);
    return value;
  }
  useEffect(() => {
    if (!token) return;
    let alive = true,
      timer: number;
    async function poll() {
      try {
        const keys = [
          "orders",
          "stats",
          "riders",
          "dispatch",
          "simulator",
          "delays",
        ];
        const results = await Promise.all(keys.map((k) => api("admin/" + k)));
        if (alive) {
          setData(
            Object.fromEntries(keys.map((k, i) => [k, results[i]])) as Data,
          );
          setError("");
        }
      } catch (e) {
        if (alive) setError(String(e));
      }
      if (alive) timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [token]);
  if (!token)
    return (
      <main className="grid min-h-screen place-items-center">
        <form
          className="card grid gap-4 w-80"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await api(
                "auth/login",
                Object.fromEntries(new FormData(e.currentTarget)),
              );
              if (r.role !== "ADMIN") throw Error("Admin role required");
              setToken(r.token);
              setError("");
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          <h1>
            Tomato <small>Operations</small>
          </h1>
          <input name="email" type="email" placeholder="Admin email" required />
          <input
            name="password"
            type="password"
            placeholder="Password"
            required
          />
          <button className="primary">Sign in</button>
          {error}
        </form>
      </main>
    );
  const o = data?.orders.find((x) => x.id === selected) ?? data?.orders[0];
  const s = data?.stats ?? {};
  const ratio = (a: number, b: number) =>
    b ? ((100 * a) / b).toFixed(1) + "%" : "—";
  const metrics = {
    Orders: s.total,
    "Active deliveries": s.active,
    "Awaiting rider": s.waiting,
    "Online riders": s.online,
    "Free slots": s.available,
    "Assignment time": s.latency == null ? "—" : s.latency.toFixed(1) + " s",
    "Mean ETA": s.eta == null ? "—" : s.eta.toFixed(1) + " min",
    Completion: ratio(s.delivered, s.total),
    "Delay signals": s.delayed,
    "Offer timeout": ratio(s.expired, s.offers),
    "Assigned / ready": ratio(s.assigned, s.ready),
    "Orders / min": s.per_minute,
  };
  const picker = (
    <select
      value={o?.id ?? ""}
      onChange={(e) => {
        select(e.target.value);
        show("");
      }}
    >
      {data?.orders.map((o) => (
        <option key={o.id} value={o.id}>
          {o.id.slice(0, 8)} · {o.status}
        </option>
      ))}
    </select>
  );
  const delays = (
    <section>
      <h2>Recorded delay incidents</h2>
      {data?.delays.length ? (
        <ResponsiveContainer width="100%" height={250}>
          <BarChart data={data.delays} layout="vertical">
            <XAxis type="number" allowDecimals={false} />
            <YAxis
              dataKey="reason"
              type="category"
              width={185}
              tick={{ fontSize: 10 }}
            />
            <Tooltip />
            <Bar dataKey="_count" fill="#e95439" radius={5} />
          </BarChart>
        </ResponsiveContainer>
      ) : (
        <p>No incidents recorded</p>
      )}
    </section>
  );
  return (
    <div className="md:flex">
      <aside>
        <h1>
          Tomato<span> LIVE</span>
        </h1>
        {nav.map((n, i) => {
          const Icon = icons[i];
          return (
            <button
              className={i === page ? "active" : ""}
              key={n}
              onClick={() => go(i)}
            >
              <Icon size={17} />
              {n}
            </button>
          );
        })}
        <a href="/docs" target="_blank">
          <BookOpen size={17} />
          API documentation
        </a>
        <button onClick={() => location.reload()}>
          <LogOut size={17} />
          Sign out
        </button>
      </aside>
      <main className="grow min-w-0 p-5 lg:p-10">
        <header>
          <h1>{nav[page]}</h1>
          <small>
            {error
              ? "Connection issue"
              : data
                ? "● Updated every 5s"
                : "Loading…"}
          </small>
        </header>
        {error && <p role="alert">{error}</p>}
        {data && (
          <>
            {page === 0 && (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {Object.entries(metrics).map(([k, v]) => (
                    <div className="card" key={k}>
                      <small>{k}</small>
                      <h1>{v}</h1>
                    </div>
                  ))}
                </div>
                {delays}
              </>
            )}
            {page === 1 && (
              <section>
                {picker}
                <Live
                  orders={data.orders}
                  riders={data.riders}
                  id={o?.id ?? ""}
                  token={token}
                />
              </section>
            )}
            {[2, 5].includes(page) && (
              <section>
                <input
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  placeholder="Search order or actor"
                />
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {[...new Set(data.orders.map((o) => o.status))].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <Table
                  rows={data.orders
                    .filter(
                      (x) =>
                        (!filter || x.status === filter) &&
                        [x.id, x.customer_id, x.restaurant.id, x.rider_id].some(
                          (v) => v?.includes(query),
                        ),
                    )
                    .map((x) => ({
                      order: (
                        <button onClick={() => select(x.id)}>
                          {x.id.slice(0, 8)}
                        </button>
                      ),
                      status: x.status,
                      total: x.total,
                      payment: x.paid ? "Paid" : "Pending",
                      customer: x.customer_id,
                      restaurant: x.restaurant.id,
                      rider: x.rider_id,
                      ETA: x.eta_minutes,
                      created: new Date(x.created).toLocaleString(),
                    }))}
                />
                {o && (
                  <>
                    <h2>Timeline · {o.id}</h2>
                    {o.history.map((h) => (
                      <p key={h.status}>
                        {new Date(h.created).toLocaleTimeString()} · {h.status}
                      </p>
                    ))}
                  </>
                )}
              </section>
            )}
            {page === 3 && (
              <section>
                <Table
                  rows={data.riders.map(({ position, ...r }) => ({
                    ...r,
                    assignments: r.assignments.join(", "),
                  }))}
                />
              </section>
            )}
            {page === 4 && (
              <>
                <section>
                  <h2>Queue</h2>
                  <Table rows={[data.dispatch.queue]} />
                  <h2>Zones</h2>
                  <Table
                    rows={Object.entries(data.dispatch.zones).map(
                      ([zone, row]) => ({ zone, ...row }),
                    )}
                  />
                </section>
                <section>
                  <h2>Offers</h2>
                  <Table
                    rows={data.dispatch.offers.map((r) => ({
                      ...r,
                      seconds:
                        r.status === "PENDING"
                          ? Math.max(
                              0,
                              Math.ceil(
                                (Date.parse(String(r.expires)) - Date.now()) /
                                  1000,
                              ),
                            )
                          : null,
                    }))}
                  />
                </section>
              </>
            )}
            {page === 6 && delays}
            {page === 7 && (
              <section>
                {o ? (
                  <>
                    {picker}
                    <p>
                      ETA {o.eta_minutes ?? "—"} min ·{" "}
                      {o.paid ? "Paid" : "Payment pending"}
                    </p>
                    {[
                      "Why is it late?",
                      "Where is my order?",
                      "Has it been picked up?",
                    ].map((q) => (
                      <button key={q} onClick={() => ask(q)}>
                        {q}
                      </button>
                    ))}
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        show("Checking order…");
                        try {
                          const r = await api("support/ask", {
                            order_id: o.id,
                            question,
                          });
                          show(
                            [
                              r.answer,
                              r.source,
                              ...r.tools,
                              r.delay_reason,
                            ].join(" · "),
                          );
                        } catch (e) {
                          show(String(e));
                        }
                      }}
                    >
                      <input
                        required
                        className="w-2/3"
                        value={question}
                        onChange={(e) => ask(e.target.value)}
                      />
                      <button className="primary">Ask</button>
                    </form>
                    <p>{answer}</p>
                  </>
                ) : (
                  <p>No orders yet</p>
                )}
              </section>
            )}
            {page === 8 && (
              <section>
                <h2>Evaluation traffic</h2>
                <p>Creates persistent test orders and signed mock payments.</p>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const values = Object.fromEntries(
                      new FormData(e.currentTarget),
                    );
                    try {
                      await api("admin/simulator", {
                        orders: +values.orders,
                        riders: +values.riders,
                        ignore: +values.ignore,
                      });
                    } catch (e) {
                      setError(String(e));
                    }
                  }}
                >
                  Orders{" "}
                  <input
                    type="number"
                    min="1"
                    max="300"
                    name="orders"
                    defaultValue={200}
                  />{" "}
                  Riders{" "}
                  <input
                    type="number"
                    min="1"
                    max="100"
                    name="riders"
                    defaultValue={100}
                  />{" "}
                  Ignore fraction{" "}
                  <input
                    type="number"
                    name="ignore"
                    min="0"
                    max="1"
                    step=".01"
                    defaultValue={0.03}
                  />
                  <button className="primary" disabled={data.simulator.running}>
                    Start
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      api("admin/simulator", undefined, "DELETE").catch((e) =>
                        setError(String(e)),
                      )
                    }
                  >
                    Stop
                  </button>
                </form>
                <Table
                  rows={Object.entries(data.simulator.stats ?? {}).map(
                    ([metric, value]) => ({ metric, value }),
                  )}
                />
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
