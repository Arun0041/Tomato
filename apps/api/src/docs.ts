import swagger from "swagger-ui-express";
import { z } from "zod";
import type { Express } from "express";
import { actors, credentials } from "./auth.js";
import { point } from "./core.js";
import { createBody, statusBody } from "./orders.js";
import { payment } from "./payments.js";
import { question } from "./support.js";
import { provision, simInput } from "./admin.js";
const id = z.uuid(),
  str = z.string(),
  num = z.number(),
  bool = z.boolean();
const actor = z.object({ id, token: str });
const order = z.object({
  id,
  status: statusBody.shape.status,
  total: num,
  paid: bool,
  customer_id: id,
  restaurant_id: id,
  lat: num,
  lng: num,
});
const assignment = z.object({
  order_id: id,
  rider_id: id,
  offer_id: id,
  active: bool,
});
const error = z.object({
  error: z.object({ code: str, message: str, request_id: id }),
});
const json = (s: z.ZodType) => ({
  "application/json": {
    schema: z.toJSONSchema(s, { io: "input", unrepresentable: "any" }),
  },
});
const paths: Record<string, Record<string, unknown>> = {};
function add(
  method: string,
  path: string,
  summary: string,
  response: z.ZodType,
  body?: z.ZodType,
  open = false,
  header?: string,
) {
  const parameters: Array<object> = Array.from(
    path.matchAll(/\{(\w+)\}/g),
    (m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string", format: "uuid" },
    }),
  );
  if (header)
    parameters.push({
      name: header,
      in: "header",
      required: true,
      schema: { type: "string" },
      description:
        header === "X-Signature"
          ? "t=<unix seconds>,v1=<hex HMAC-SHA256 over t + '.' + raw JSON>. Default tolerance 300 seconds."
          : "Unique per customer. Identical retries return 200. Changed body returns 409.",
    });
  const responses: Record<string, unknown> = {
    default: {
      description:
        "400 validation, 401 auth, 403 ownership, 404 missing, 409 conflict, 429 throttled, 500 internal error",
      content: json(error),
    },
  };
  const status =
    method === "post" && path.endsWith("simulator")
      ? 202
      : method === "post" && path.endsWith("register")
        ? 201
        : 200;
  responses[status] = {
    description: "Success",
    content: path.endsWith("track")
      ? {
          "text/event-stream": {
            schema: { type: "string" },
            example:
              'event: location\ndata: {"status":"PICKED_UP","eta_minutes":5}\n\n',
          },
        }
      : json(response),
  };
  if (header === "Idempotency-Key") responses[201] = responses[200];
  (paths[path] ??= {})[method] = {
    summary,
    parameters,
    security: open ? [] : [{ bearer: [] }],
    requestBody: body ? { required: true, content: json(body) } : undefined,
    responses,
  };
}
add(
  "post",
  "/api/auth/register",
  "Register customer",
  actor,
  credentials,
  true,
);
add(
  "post",
  "/api/auth/login",
  "Get role token",
  actor.extend({ role: str }),
  credentials,
  true,
);
add(
  "post",
  "/api/eval/actors",
  "Bootstrap test actors when ENABLE_EVAL_ENDPOINTS=true",
  z.object({
    riders: z.array(actor.extend({ capacity: num })),
    restaurants: z.array(actor),
    customers: z.array(actor),
  }),
  actors,
  true,
);
add(
  "post",
  "/api/orders",
  "Create order with total or priced items in minor units",
  order,
  createBody,
  false,
  "Idempotency-Key",
);
add(
  "get",
  "/api/orders/{id}",
  "Read own order",
  order.extend({
    rider_id: id.nullable(),
    items: z.array(z.object({ name: str, quantity: num, price: num })),
  }),
);
add(
  "post",
  "/api/orders/{id}/status",
  "Advance or cancel an order",
  order,
  statusBody,
);
add(
  "get",
  "/api/orders/{id}/track",
  "Bearer fetch stream with snapshot, status, payment, assignment and location",
  str,
);
add(
  "post",
  "/api/riders/{id}/location",
  "Update current coordinates",
  z.object({ ok: bool }),
  point,
);
add(
  "get",
  "/api/riders/{id}/offers",
  "List pending unexpired offers",
  z.object({ offers: z.array(z.object({ offer_id: id, order_id: id })) }),
);
add(
  "post",
  "/api/riders/{id}/offers/{offerId}/accept",
  "Exchange reservation for assignment",
  assignment,
);
add(
  "post",
  "/api/payments/webhook",
  "Record signed payment once",
  z.object({ received: bool, duplicate: bool }),
  payment,
  true,
  "X-Signature",
);
add(
  "post",
  "/api/support/ask",
  "Ask about a specific order",
  z.object({
    answer: str,
    order_id: id,
    status: str,
    eta_minutes: num.nullable(),
    delay_reason: str,
    source: str,
    tools: z.array(str),
  }),
  question,
);
add(
  "post",
  "/api/admin/accounts",
  "Provision rider or restaurant",
  z.object({ id, role: str }),
  provision,
);
for (const name of [
  "orders",
  "stats",
  "dispatch",
  "delays",
  "riders",
  "simulator",
])
  add(
    "get",
    "/api/admin/" + name,
    "Admin " + name,
    name === "orders"
      ? z.array(order)
      : ["riders", "delays"].includes(name)
        ? z.array(z.looseObject({}))
        : z.looseObject({}),
  );
add(
  "post",
  "/api/admin/simulator",
  "Start local evaluation",
  z.object({ started: bool }),
  simInput,
);
add(
  "delete",
  "/api/admin/simulator",
  "Stop simulation",
  z.object({ stopping: bool }),
);
for (const name of ["health", "ready"])
  add("get", "/" + name, "Check " + name, z.looseObject({}), undefined, true);
add(
  "post",
  "/api/riders/{id}/offline",
  "End rider availability until the next ping",
  z.object({ ok: bool }),
);
export const specification = {
  openapi: "3.1.0",
  info: {
    title: "Tomato Live",
    version: "1.0.0",
    description:
      "Set DATABASE_URL, REDIS_URL, JWT_SECRET and WEBHOOK_SECRET. Bootstrap actors in evaluation mode. Use customer token to create PLACED, sign payment, use restaurant token for ACCEPTED → READY. Poll and accept a rider offer, then use rider token for PICKED_UP → DELIVERED. Customer may cancel PLACED. Restaurant or admin may cancel ACCEPTED or READY. Use fetch with Authorization: Bearer and read the tracking response stream. Reconnect for a fresh snapshot.",
  },
  components: {
    securitySchemes: {
      bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
  paths,
};
export function docs(app: Express) {
  app.get("/docs/openapi.json", (req, res) => {
    res.json(specification);
  });
  app.use("/docs", swagger.serve, swagger.setup(specification));
}
