// Separate executable and synthetic datastore. Never imported by the production server.
import express from "express";
import { randomUUID } from "node:crypto";
import { app } from "./app.js";
import { env, close, check, Fault } from "./core.js";
import { admin, simInput } from "./admin.js";
import { support } from "./support.js";
import { tracking, subscriber } from "./tracking.js";
import { limit } from "./limits.js";
import { ZodError } from "zod";

const database = new URL(env.DATABASE_URL);
if (
  !env.ENABLE_EVAL_ENDPOINTS ||
  env.AI_API_KEY ||
  database.hostname !== "demo-db" ||
  database.pathname !== "/tomato_demo" ||
  new URL(env.REDIS_URL).hostname !== "demo-cache"
) {
  throw Error("Team demo requires isolated test services");
}
// Only the simulator can call the full actor, order and mock payment APIs.
const internal = app.listen(env.PORT, "127.0.0.1");
const guest = express();
guest.disable("x-powered-by");
guest.use(express.json({ limit: "4kb" }));
guest.use((req, res, next) => {
  // Allow exactly the demo views. Never accept an account, webhook, or order mutation.
  const read =
    req.method === "GET" &&
    (/^\/api\/admin\/(orders|riders|stats|dispatch|delays|simulator)$/.test(
      req.path,
    ) ||
      /^\/api\/orders\/[a-f0-9-]{36}\/track$/.test(req.path));
  const run =
    req.path === "/api/admin/simulator" &&
    ["POST", "DELETE"].includes(req.method);
  const ask = req.path === "/api/support/ask" && req.method === "POST";
  check(read || run || ask, 404, "NOT_FOUND");
  if (run && req.method === "POST") {
    const input = simInput.parse(req.body);
    check(
      input.orders <= 30 && input.riders <= 15,
      400,
      "DEMO_LIMIT",
      "Choose at most 30 orders and 15 riders.",
    );
  }
  // Shared read projection on synthetic records only. No accounts or tokens issued.
  req.actor = { role: "ADMIN", id: "00000000-0000-4000-8000-000000000000" };
  req.requestId = randomUUID();
  req.expires = Date.now() + 900000;
  res.set("Cache-Control", "no-store");
  next();
});
guest.use(limit("demo", 1200));
guest.post("/api/admin/simulator", limit("demo-start", 4));
guest.post("/api/support/ask", limit("demo-ask", 60));
admin(guest);
support(guest);
tracking(guest);
const errors: express.ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status =
    err instanceof Fault
      ? err.status
      : err instanceof ZodError || err.status === 400
        ? 400
        : 500;
  res.status(status).json({
    error: {
      code: err instanceof Fault ? err.code : "DEMO_ERROR",
      message:
        err instanceof Fault ? err.message : "Unable to process demo request",
      request_id: req.requestId ?? randomUUID(),
    },
  });
};
guest.use(errors);
const server = guest.listen(3100, "0.0.0.0");
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    internal.close();
    server.close(() => void Promise.all([subscriber.quit(), close()]));
    setTimeout(() => {
      internal.closeAllConnections();
      server.closeAllConnections();
    }, 5000).unref();
  });
