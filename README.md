# Tomato Live · Intelligent Delivery Dispatch Engine

Single-city food delivery API, queue worker and operations dashboard. The HTTP process records READY and its outbox event in PostgreSQL. A separate worker selects riders. A confirmed assignment always consumes a previously reserved slot.

## Implementation

- [x] JWT roles, scrypt passwords, Zod, ownership checks, request IDs, Pino, Swagger UI
- [x] Customer-scoped idempotency, order history, signed payment verification
- [x] Redis GEO and online expiry, BullMQ retries, atomic offers, recovery
- [x] Bearer SSE tracking, refreshed ETA, scoped support tools and deterministic fallback
- [x] Two-order route planning, zone-based surge response, distributed minute limits
- [x] Live operations dashboard, HTTP simulator, race tests, Compose and CI configuration
- [ ] Public repository, external hosting and production monitoring

See [architecture](ARCHITECTURE.md), [interview walkthrough](WALKTHROUGH.md) and [AI usage](AI_USAGE.md). Code lives in apps/api/src, migrations in apps/api/prisma, tests in apps/api/tests, React in apps/dashboard, and HTTP load drivers in scripts. The pnpm workspace shares one root toolchain. The API serves the Vite bundle at /ops/ in the same image.

## Local setup

Use Node.js 24, pnpm 10.28.2, Docker with Compose v2 and free ports 3000, 55432 and 56379. On a fresh checkout copy .env.example to .env once. Keep .env out of Git. An existing test workspace may already have this file.

1. Use separate random values for JWT_SECRET (at least 32 characters), POSTGRES_PASSWORD (URL-safe hex recommended) and WEBHOOK_SECRET (at least 16 characters). Set the same database password in DATABASE_URL. Keep the supplied REDIS_URL for local Compose. Set ADMIN_EMAIL and a unique ADMIN_PASSWORD of 12–128 characters to seed one admin.
2. **Isolated evaluation only** requires ENABLE_EVAL_ENDPOINTS=true and WEBHOOK_SECRET=whsec_aiopen_r2_test. This is a public test signing value. Anyone with access to an evaluation instance can create actors and simulate payments. Use a dedicated database and Redis instance. Disable evaluation and replace the signing value outside assessments.
3. Optional AI_API_KEY, AI_BASE_URL and AI_MODEL enable a chat completions provider with tool support. Use the provider root including /v1, without /chat/completions. Without a key, support returns source order_data. See .env.example for feature flags, units, timeout, origin and worker concurrency.

```sh
pnpm install --frozen-lockfile
pnpm generate
docker compose -f compose.yaml -f compose.local.yaml up -d --wait postgres redis
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Seed only once per database. Log in with the configured admin email and password. There is no shared default password. Evaluation tokens work immediately without passwords. Normal customers register through POST /api/auth/register. An admin provisions rider or restaurant accounts with POST /api/admin/accounts. Use POST /api/auth/login with email and password to obtain an expiring bearer token.

Open [Swagger](http://localhost:3000/docs), [OpenAPI JSON](http://localhost:3000/docs/openapi.json), [Vite dashboard](http://localhost:5173/ops/) or [built dashboard](http://localhost:3000/ops/) after pnpm build. /health reports the API process. /ready reports database, Redis, queue and worker heartbeat and gives 503 until ready.

## API exercise

All monetary fields are **integer minor units**. The caller supplies prices for this assessment. Production checkout would recompute them from a trusted catalog. Use JSON and Authorization with Bearer plus the appropriate token, except on registration, login, actor bootstrap and signed webhooks. Swagger accepts the raw JWT via Authorize. The following PowerShell example uses one rider. Start in a fresh test region and run it in one pass so the initial rider position is fresh.

```powershell
$api = "http://localhost:3000/api"
function Send-TomatoRequest($path,$payload,$token,$key) {
  $headers = @{}
  if ($token) { $headers.Authorization = "Bearer $token" }
  if ($key) { $headers["Idempotency-Key"] = $key }
  Invoke-RestMethod "$api/$path" -Method Post -ContentType application/json -Headers $headers -Body (ConvertTo-Json $payload -Depth 6)
}
$p = @{lat=31.256;lng=75.705}
$a = Send-TomatoRequest "eval/actors" @{riders=1;restaurants=1;customers=1;near=$p;rider_capacity=2}
$c = $a.customers[0]
$r = $a.riders[0]
$kitchen = $a.restaurants[0]
$body = @{restaurant_id=$kitchen.id;delivery_location=@{lat=31.26;lng=75.71};items=@(@{name="Burger";quantity=2;price=150});total=300}
$o = Send-TomatoRequest "orders" $body $c.token ([guid]::NewGuid().ToString())
$id = $o.id
pnpm payment $id 300
Send-TomatoRequest "orders/$id/status" @{status="ACCEPTED"} $kitchen.token
Send-TomatoRequest "riders/$($r.id)/location" $p $r.token
Send-TomatoRequest "orders/$id/status" @{status="READY"} $kitchen.token
$rh = @{Authorization="Bearer $($r.token)"}
foreach ($i in 1..30) {
  Start-Sleep -Milliseconds 400
  $offer = (Invoke-RestMethod "$api/riders/$($r.id)/offers" -Headers $rh).offers | Where-Object order_id -eq $id
  if ($offer) { break }
}
if (!$offer) { throw "Check worker readiness and competing riders" }
Send-TomatoRequest "riders/$($r.id)/offers/$($offer.offer_id)/accept" @{} $r.token
Send-TomatoRequest "orders/$id/status" @{status="PICKED_UP"} $r.token
Send-TomatoRequest "riders/$($r.id)/location" @{lat=31.258;lng=75.707} $r.token
Send-TomatoRequest "support/ask" @{order_id=$id;question="Where is my order?"} $c.token
Send-TomatoRequest "orders/$id/status" @{status="DELIVERED"} $r.token
Invoke-RestMethod "$api/orders/$id" -Headers @{Authorization="Bearer $($c.token)"}
```

For live observation pause before pickup and run the command below with your customer token and order ID, or select the order in Live operations. Keep sending rider locations every five seconds. Reconnect after network loss for a fresh snapshot. No JWT is put in the URL.

```sh
curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" http://localhost:3000/api/orders/ORDER_ID/track
```

The stream emits snapshot, status, payment, assignment and location with current fields including status, total, rider, timestamp and eta_minutes. A missing position gives null ETA. The road estimate uses distance, average speed and optional batched stops. No turn-by-turn routing is involved.

- Supply total or priced items, or both with a matching sum. restaurantId and deliveryLocation are accepted aliases. Support accepts orderId. Avoid supplying multiple spellings together. Same customer plus same key and normalized input returns the original order ID. Different payload returns 409.
- Customers may cancel PLACED. The owning restaurant or admin may cancel ACCEPTED or READY. Use status CANCELLED. After pickup only the assigned rider can finish. Payment never advances the order automatically.
- The payment helper signs the exact JSON bytes of payment.succeeded with X-Signature t=unix_seconds,v1=hex_hmac_sha256 over timestamp, dot and body. The order amount must match. Default tolerance is 300 seconds. Identical signed retries return 200 with duplicate true. Reusing an ID with changed bytes returns 409. Forged or stale signatures return 401.
- Each error has an error object with code, message and request_id. The request ID is also in X-Request-ID. Limits are per minute. Auth uses 40 per socket IP. Authenticated users have 3000 general requests, 700 creates, 120 pings, 300 accepts and 60 support requests. HTTP 429 includes Retry-After.

## Team demo

Open [the shared sandbox](https://tomato.vectorbase.in/ops/?demo=1) or choose **Open team demo** on the hosted sign-in page. No password is needed for sample data. Click Start, then Live operations to watch simulated riders. Up to 30 orders and 15 riders share one run. Anyone in the demo can see the same sample data and stop a run. Do not enter personal information.

Production uses the ordinary login and keeps ENABLE_EVAL_ENDPOINTS=false. The demo runs a separate executable in apps/api/src/demo.ts with a dedicated database, Redis, worker, signing values and private evaluation API. Only the allowlisted views, tracking, support and simulator controls are exposed. The simulator sends payments to its own internal loopback API. No external AI key is required.

For the VM setup see docs/demo.compose.yaml. Use a separate Compose project directory containing this file as compose.yaml, compiled dist/apps/api, and a private .env containing independent DEMO_DB_PASSWORD, DEMO_JWT_SECRET and DEMO_WEBHOOK_SECRET random hex values. Build the main Dockerfile with the matching source and substitute its image tag in the demo compose file. Route /demo/* through Caddy with handle_path to 127.0.0.1:3100. Build the client with VITE_TEAM_DEMO=true to display the team link. Only enable this link with the separate sandbox available. Monitor disk usage as sample records accumulate.

## Tests and load drivers

Use an isolated migrated database, Redis and evaluation settings. Run the worker during integration and concurrency tests. Tests start their own Supertest API. The CLI drivers need both processes and API_URL pointing to that API. They write through HTTP and read PostgreSQL for final timing and offer audits. Do not aim them at production. Each run persists data. The simulator now takes its riders offline after each run. Stop lets accepted deliveries finish and cancels the run's remaining open orders through authenticated status requests. If a process crashes, wait at least 60 seconds for stale riders to expire before repeating in that region.

```sh
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:integration
pnpm test:concurrency
pnpm simulator
pnpm benchmark
```

The simulator creates 100 riders and 200 orders. Benchmark creates 100 riders and 300 orders over two minutes, stops three riders from pinging, cancels a sample and randomizes acceptance. Wait up to 80 additional seconds for remaining work. Times below measure READY to successful acceptance, including rider response and expired offers. They are local observations.

| Run | Created | Delivered | Cancelled | Timeouts | Average ms | p95 ms | HTTP errors |
|---|---:|---:|---:|---:|---:|---:|---:|
| Benchmark | 300 | 293 | 7 | 14 | 3436 | 5275 | 0 / 14738 |
| Simulator immediately after benchmark | 200 | 200 | 0 | 69 | 12461 | 33032 | 0 / 9741 |
| Simulator after previous riders aged out | 200 | 200 | 0 | 2 | 3580 | 6293 | 0 / 6835 |

All three reported zero unassigned non-cancelled orders, duplicate assignments, capacity violations, expired acceptances and idempotency violations. The first simulator shared a zone with still-eligible earlier actors. The repeat intentionally ignored two offers. See [verification notes](AI_USAGE.md) for the test suite and limitations.

## Docker and hosting

For a fresh host use the base compose.yaml only. It supplies internal database and Redis addresses, starts PostgreSQL 17 and Redis 7 with persistent volumes, runs migrations before the API starts, and waits for API health before starting the worker. The API serves the compiled dashboard. Avoid running a separate local API on the same port.

```sh
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose exec api node dist/apps/api/prisma/seed.js
curl -f http://127.0.0.1:3000/ready
docker compose logs --tail 100 api worker
```

Skip seed if the admin exists. Only port 3000 on loopback is published. On a persistent VM terminate TLS with a reverse proxy using [the SSE example](docs/nginx.conf). For Dokploy use the same services and route the domain to the API's internal port 3000. Configure secrets outside Git and keep PostgreSQL and Redis private. Use a durable host independent of your workstation. No public host has been provisioned.

Through **January 31, 2027**, keep hosting, DNS and TLS active, monitor /ready externally, inspect queue growth, oldest pending orders, disk usage, Redis memory and failed jobs daily. Back up PostgreSQL and the Redis AOF volume, test restores on an isolated host, and pin a known good image before updates. Test migrations and rollback compatibility before rollout. After a restart check /ready and exercise signed payment, dispatch and SSE. Do not remove persistent volumes when stopping services.

## Limits

Dashboard orders and offers show the most recent 300, and live delay and ETA sampling covers up to 300 open orders. The UI polls summaries every five seconds. Its selected order uses SSE. The dashboard simulator is process-local. Zone summaries scan the live fleet. Pub/Sub is best effort. A disconnected client receives current state on reconnect. Accounts have no password recovery, and refunds, durable replay, reassignment after accepted rider loss, road routing and multi-city partitioning remain outside this implementation. External AI, CI on GitHub and public availability require separate verification.
