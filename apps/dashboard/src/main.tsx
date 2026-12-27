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
                <td
                  key={k}
                  title={React.isValidElement(v) ? undefined : String(v ?? "")}
                >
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
function Countdown({ expires }: { expires: string }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{Math.max(0, Math.ceil((Date.parse(expires) - now) / 1000))} s</>;
}
const teamEmail =
  location.hostname === "tomato.vectorbase.in"
    ? "admin@tomato.vectorbase.in"
    : "";
const hasDemo = import.meta.env.VITE_TEAM_DEMO === "true";
const demo =
  hasDemo && new URLSearchParams(location.search).get("demo") === "1";
function App() {
  const [payment, filterPayment] = useState(""),
    [action, setAction] = useState(""),
    [simError, setSimError] = useState("");
  const runInput = React.useRef({
    orders: demo ? 8 : 200,
    riders: demo ? 4 : 100,
    ignore: demo ? 0 : 0.03,
  });
  const request = React.useRef(0);
  const simulationVersion = React.useRef(0);
  const [stopping, setStopping] = useState(false);
  const [answerId, answered] = useState("");

  const [token, setToken] = useState(""),
    [error, setError] = useState(""),
    [data, setData] = useState<Data>(),
    [page, go] = useState(demo ? 8 : 0),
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
    const r = await fetch((demo ? "/demo/api/" : "/api/") + path, {
      method,
      headers: {
        ...(demo ? {} : { Authorization: "Bearer " + token }),
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await r.json();
    if (r.status === 401 && token) {
      setToken("");
      setData(undefined);
      show("");
      request.current++;
      throw Error("Session expired. Sign in again.");
    }
    if (!r.ok) throw Error(value.error?.message ?? "Request failed");
    return value;
  }
  useEffect(() => {
    if (!token && !demo) return;
    let alive = true,
      timer: number;
    async function poll() {
      try {
        const version = simulationVersion.current;
        const keys = [
          "orders",
          "stats",
          "riders",
          "dispatch",
          "simulator",
          "delays",
        ];
        const results = await Promise.all(keys.map((k) => api("admin/" + k)));
        if (alive && version === simulationVersion.current) {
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
  useEffect(() => {
    if (!data?.simulator.running) setStopping(false);
  }, [data?.simulator.running]);
  useEffect(() => {
    if (
      (page === 1 || page === 7) &&
      data?.orders.length &&
      !data.orders.some((x) => x.id === selected)
    ) {
      if (demo && page === 1) {
        const active = data.orders.find(
          (order) => !["DELIVERED", "CANCELLED"].includes(order.status),
        );
        if (active) select(active.id);
      } else select(data.orders[0].id);
    }
  }, [page, data, selected]);
  if (!token && !demo)
    return (
      <main className="grid min-h-screen place-items-center p-4">
        <form
          className="card grid gap-3 w-full max-w-sm"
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
          {hasDemo && (
            <div className="demo-entry">
              <a className="primary block text-center" href="?demo=1">
                Open team demo
              </a>
              <p>
                No password needed. Try live tracking and the simulator with
                sample orders.
              </p>
            </div>
          )}
          <label htmlFor="team-email">Admin email</label>
          <input
            id="team-email"
            defaultValue={teamEmail}
            name="email"
            type="email"
            autoComplete="username"
            placeholder="Admin email"
            required
          />
          <label htmlFor="team-password">Password</label>
          <input
            id="team-password"
            autoComplete="current-password"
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
  const filtered =
    data?.orders.filter(
      (x) =>
        (!filter || x.status === filter) &&
        (!payment || (x.paid ? "Paid" : "Pending") === payment) &&
        [x.id, x.customer_id, x.restaurant_id, x.rider_id].some((v) =>
          v?.includes(query.trim().toLowerCase()),
        ),
    ) ?? [];
  const list = [2, 5].includes(page) ? filtered : data?.orders;
  const o = list?.find((x) => x.id === selected) ?? list?.[0];
  async function simulationControl(start: boolean) {
    simulationVersion.current++;
    setAction(start ? "Starting…" : "Stopping…");
    setSimError("");
    try {
      await api(
        "admin/simulator",
        start ? runInput.current : undefined,
        start ? "POST" : "DELETE",
      );
      if (demo && start) select("");
      const simulator = await api("admin/simulator");
      setStopping(!start && simulator.running);
      setData((d) => (d ? { ...d, simulator } : d));
    } catch (err) {
      setSimError(String(err));
    } finally {
      simulationVersion.current++;
      setAction("");
    }
  }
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
      aria-label="Select order"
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
              onClick={() => {
                if (page !== i) {
                  search("");
                  setFilter("");
                  filterPayment("");
                  go(i);
                  window.scrollTo(0, 0);
                }
              }}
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
        <button
          onClick={() => (demo ? location.assign("/ops/") : location.reload())}
        >
          <LogOut size={17} />
          {demo ? "Exit demo" : "Sign out"}
        </button>
      </aside>
      <main className="grow min-w-0 p-5 lg:p-10">
        {demo && (
          <p className="demo-banner">Team demo · Shared sample data only</p>
        )}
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
                  demo={demo}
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
                  aria-label="Order status"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                >
                  <option value="">All statuses</option>
                  {[...new Set(data.orders.map((o) => o.status))].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                {page === 5 && (
                  <select
                    aria-label="Payment status"
                    value={payment}
                    onChange={(e) => filterPayment(e.target.value)}
                  >
                    <option value="">All payments</option>
                    <option>Paid</option>
                    <option>Pending</option>
                  </select>
                )}
                <p>
                  {filtered.length} matching{" "}
                  {filtered.length === 1 ? "order" : "orders"} · Latest 300
                </p>
                <Table
                  rows={filtered.map((x) => ({
                    order: (
                      <button
                        title={x.id}
                        className={o?.id === x.id ? "active" : ""}
                        onClick={() => {
                          select(x.id);
                          show("");
                          document
                            .getElementById("timeline")
                            ?.scrollIntoView({ block: "nearest" });
                        }}
                      >
                        {x.id.slice(0, 8)}
                      </button>
                    ),
                    status: x.status,
                    total: x.total,
                    payment: x.paid ? "Paid" : "Pending",
                    ...(page === 5
                      ? {
                          received: x.payment?.amount,
                          paid_at: x.payment
                            ? new Date(x.payment.created).toLocaleString()
                            : null,
                        }
                      : {}),
                    customer: x.customer_id,
                    restaurant: x.restaurant.id,
                    rider: x.rider_id,
                    ETA: x.eta_minutes,
                    created: new Date(x.created).toLocaleString(),
                  }))}
                />
                {o && (
                  <>
                    <h2 id="timeline">Timeline · {o.id}</h2>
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
                  rows={[...data.riders]
                    .sort(
                      (a, b) =>
                        Number(!!b.position) - Number(!!a.position) ||
                        b.occupied - a.occupied,
                    )
                    .map(({ position, ...r }) => ({
                      id: r.id,
                      status: r.status,
                      capacity: r.capacity,
                      occupied: r.occupied,
                      reserved: r.reserved,
                      available: r.available,
                      last_seen: r.last_seen
                        ? new Date(r.last_seen).toLocaleString()
                        : null,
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
                      order: r.order_id,
                      rider: r.rider_id,
                      status: r.status,
                      remaining:
                        r.status === "PENDING" ? (
                          <Countdown expires={String(r.expires)} />
                        ) : null,
                      km: r.distance,
                      retries: r.attempts,
                      latency_ms: r.latency_ms,
                      offer: r.id,
                      created: r.created,
                      expires: r.expires,
                      accepted: r.accepted,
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
                        const serial = ++request.current;
                        answered(o.id);
                        show("Checking order…");
                        try {
                          const r = await api("support/ask", {
                            order_id: o.id,
                            question,
                          });
                          if (serial === request.current)
                            show(
                              [
                                r.answer,
                                r.source,
                                ...r.tools,
                                r.delay_reason,
                              ].join(" · "),
                            );
                        } catch (e) {
                          if (serial === request.current) show(String(e));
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
                    <p role="status">{answerId === o.id ? answer : ""}</p>
                  </>
                ) : (
                  <p>No orders yet</p>
                )}
              </section>
            )}
            {page === 8 && hasDemo && !demo && (
              <section>
                <h2>Simulator</h2>
                <p>
                  Run signed mock payments, delivery assignments and moving
                  riders in the isolated demo. Your production data stays
                  separate.
                </p>
                <a href="?demo=1" className="primary inline-block">
                  Open team demo
                </a>
              </section>
            )}
            {page === 8 && (!hasDemo || demo) && (
              <section>
                <h2>{demo ? "Simulate deliveries" : "Evaluation traffic"}</h2>
                <p>
                  {demo
                    ? "Choose up to 30 orders and 15 riders. Start a run, then open Live operations to follow a rider."
                    : "Creates persistent test orders and signed mock payments."}
                </p>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const values = Object.fromEntries(
                      new FormData(e.currentTarget),
                    );
                    runInput.current = {
                      orders: +values.orders,
                      riders: +values.riders,
                      ignore: +values.ignore,
                    };
                    await simulationControl(true);
                  }}
                >
                  Orders{" "}
                  <input
                    type="number"
                    min="1"
                    max={demo ? 30 : 300}
                    aria-label="Order count"
                    required
                    name="orders"
                    disabled={!!action || data.simulator.running}
                    defaultValue={runInput.current.orders}
                  />{" "}
                  Riders{" "}
                  <input
                    type="number"
                    min="1"
                    max={demo ? 15 : 100}
                    aria-label="Rider count"
                    required
                    name="riders"
                    disabled={!!action || data.simulator.running}
                    defaultValue={runInput.current.riders}
                  />{" "}
                  Ignore fraction{" "}
                  <input
                    type="number"
                    aria-label="Ignore fraction"
                    required
                    name="ignore"
                    min="0"
                    max="1"
                    step=".01"
                    disabled={!!action || data.simulator.running}
                    defaultValue={runInput.current.ignore}
                  />
                  <button
                    className="primary"
                    disabled={!!action || data.simulator.running}
                  >
                    Start
                  </button>
                  <button
                    type="button"
                    disabled={!!action || stopping || !data.simulator.running}
                    onClick={() => simulationControl(false)}
                  >
                    Stop
                  </button>
                </form>
                <p role="status">
                  {action ||
                    (data.simulator.running
                      ? stopping
                        ? "Stopping…"
                        : "Running"
                      : data.simulator.stats?.interrupted
                        ? "Stopped"
                        : data.simulator.stats?.finished
                          ? "Completed"
                          : "Idle")}
                </p>
                {simError && <p role="alert">{simError}</p>}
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
