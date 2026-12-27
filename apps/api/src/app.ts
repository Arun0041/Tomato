import { limit } from "./limits.js";
import { admin } from "./admin.js";
import { docs } from "./docs.js";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import { Prisma } from "@prisma/client";
import { env, db, redis, queue, log, Fault } from "./core.js";
import { authenticate, publicRoutes } from "./auth.js";
import { orders } from "./orders.js";
import { webhook } from "./payments.js";
import { riders } from "./dispatch.js";
export const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  req.requestId = randomUUID();
  res.set("X-Request-ID", req.requestId);
  res.on("finish", () =>
    log.info(
      {
        request_id: req.requestId,
        method: req.method,
        path: req.route?.path,
        status: res.statusCode,
      },
      "request",
    ),
  );
  next();
});
app.use(cors({ origin: env.CORS_ORIGIN || false }));
app.use(
  express.json({
    limit: "128kb",
    inflate: false,
    verify(req, res, buf) {
      (req as express.Request).raw = buf;
    },
  }),
);
app.get("/health", (req, res) => {
  res.json({ api: "up" });
});
app.get("/ready", async (req, res) => {
  const results = await Promise.allSettled(
    [
      db.$queryRaw`SELECT 1`,
      redis.ping(),
      queue.getJobCounts(),
      redis.get("worker").then((v) => {
        if (!v) throw Error();
      }),
    ].map((call) =>
      Promise.race([
        call,
        new Promise((_, reject) => setTimeout(reject, 2000).unref()),
      ]),
    ),
  );
  res
    .status(results.every((r) => r.status === "fulfilled") ? 200 : 503)
    .json(
      Object.fromEntries(
        results.map((r, i) => [
          ["database", "redis", "queue", "worker"][i],
          r.status === "fulfilled",
        ]),
      ),
    );
});
app.use("/api/auth", limit("auth", 40));
docs(app);
app.use("/ops", express.static("apps/dashboard/dist"));
publicRoutes(app);
app.post("/api/payments/webhook", webhook);
app.use("/api", authenticate);
app.use("/api", limit("general", 3000));
app.post("/api/orders", limit("create", 700));
app.post("/api/riders/:id/location", limit("location", 120));
app.post("/api/riders/:id/offers/:offerId/accept", limit("accept", 300));
app.post("/api/support/ask", limit("support", 60));
orders(app);
admin(app);

tracking(app);
support(app);
riders(app);
app.use(() => {
  throw new Fault(404, "NOT_FOUND");
});
const errors: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  let fault = new Fault(500, "INTERNAL_ERROR");
  if (err instanceof Fault) fault = err;
  else if (err instanceof ZodError)
    fault = new Fault(
      400,
      "INVALID_INPUT",
      err.issues.map((i) => i.path.join(".") + " " + i.message).join(", "),
    );
  else if (
    err instanceof Prisma.PrismaClientKnownRequestError &&
    err.code === "P2002"
  )
    fault = new Fault(409, "CONFLICT");
  else if (err.status >= 400 && err.status < 500)
    fault = new Fault(err.status, "INVALID_REQUEST");
  log[fault.status >= 500 ? "error" : "debug"](
    {
      request_id: req.requestId,
      code: fault.code,
      cause: err.code ?? err.name,
    },
    "request failed",
  );
  res.status(fault.status).json({
    error: {
      code: fault.code,
      message: fault.message,
      request_id: req.requestId,
    },
  });
};
app.use(errors);

import { tracking } from "./tracking.js";
import { support } from "./support.js";
