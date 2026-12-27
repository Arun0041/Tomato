# Tomato Live architecture

One codebase runs as two processes. PostgreSQL owns commercial state. Redis holds transient coordinates, queues, rate counters, the heartbeat and fanout. The dashboard uses HTTP and the same bearer stream as customers.

```mermaid
flowchart LR
  Clients -->|JWT or signed event| API[Express API]
  API -->|transactions| PG[(PostgreSQL)]
  API -->|GEOADD and ping| R[(Redis)]
  PG -->|outbox poll| W[Worker]
  W -->|BullMQ jobs| R
  R -->|consume| W
  W -->|reserve or expire| PG
  R -->|Pub/Sub| API
  API -->|SSE| Clients
  API -->|optional tool selection| Model[Chat completions]
```

## Storage

```mermaid
erDiagram
 USERS ||--o| RIDERS : profile
 USERS ||--o| RESTAURANTS : profile
 USERS ||--o{ ORDERS : places
 RESTAURANTS ||--o{ ORDERS : prepares
 ORDERS ||--o{ ORDER_ITEMS : contains
 ORDERS ||--|{ ORDER_STATUS_HISTORY : records
 ORDERS ||--|| IDEMPOTENCY_KEYS : created_by
 ORDERS ||--o| PAYMENTS : receives
 ORDERS ||--o{ WEBHOOK_EVENTS : verifies
 ORDERS ||--o{ DISPATCH_OFFERS : attempts
 RIDERS ||--o{ DISPATCH_OFFERS : receives
 ORDERS ||--o| ASSIGNMENTS : assigned
 DISPATCH_OFFERS ||--o| ASSIGNMENTS : confirms
 RIDERS ||--o{ ASSIGNMENTS : carries
 ORDERS ||--o{ OUTBOX_EVENTS : schedules
 ORDERS ||--o{ DELAY_INCIDENTS : experiences
```

User IDs double as rider and restaurant IDs. Prisma exposes scalar keys. The SQL migration adds foreign keys, the unique pending-offer index and check constraints. Apply migrations with migrate deploy. Review future migration diffs for accidental removal of custom constraints. Use UTC database time. Paid state, history and rider counters are denormalized inside their respective transactions.

## Order lifecycle

```mermaid
stateDiagram-v2
 [*] --> PLACED
 PLACED --> ACCEPTED: paid and restaurant accepts
 ACCEPTED --> READY: restaurant
 READY --> PICKED_UP: assigned rider
 PICKED_UP --> DELIVERED: assigned rider
 PLACED --> CANCELLED: customer
 ACCEPTED --> CANCELLED: restaurant or admin
 READY --> CANCELLED: restaurant or admin
```

An exact current-state retry returns the existing resource to an authorized reader. A transition that skips steps or moves backwards fails with 409. The order row is locked before reading the current assignment or changing state. Cancellation and delivery release the associated reservation or occupancy within that transaction.

## Dispatch and recovery

```mermaid
sequenceDiagram
 participant API
 participant DB
 participant Publisher
 participant Queue
 participant Worker
 API->>DB: READY, history, status and dispatch outbox in one commit
 Publisher->>DB: poll oldest due times
 Publisher->>Queue: enqueue with outbox ID and delay
 Publisher->>DB: delete acknowledged rows
 Queue->>Worker: dispatch order ID
 Worker->>DB: lock order and check live work
 Worker->>Queue: Redis GEOSEARCH and freshness check
 Worker->>DB: lock eligible rider, reserve, insert offer and expiry event
```

Publishing is at least once. A crash before acknowledgement can produce a repeat, including duplicate stream notifications. Outbox IDs deduplicate retained BullMQ jobs. Completed jobs may be removed, so each handler rechecks authoritative state. An expiry event is durable in the same commit as the reservation. Reconciliation runs every five seconds and requeues up to 500 oldest overdue READY orders without an assignment or valid offer. An expired reservation is released by the normal handler. Arbitrary manual counter corruption requires an operator audit.

```mermaid
sequenceDiagram
 participant Rider
 participant API
 participant PG
 Rider->>API: accept with bearer
 API->>PG: identify offer owner
 API->>PG: lock order, rider, then offer
 API->>PG: check READY, PENDING and database clock
 alt still online and before deadline
 API->>PG: conditionally stamp acceptance and convert reserved slot
 API->>PG: insert assignment and outbox, commit
 API-->>Rider: assignment
 else expired
 API-->>Rider: 409 OFFER_EXPIRED
 end
```

```mermaid
flowchart LR
 P[Pending] -->|deadline| E[Expire and decrement reserved]
 E --> R[Durable retry]
 R --> N[Skip timed out rider for 60 s]
 N -->|available| P
 N -->|none| B[Expand radius and back off]
 B --> R
```

Candidates use Redis distance order, with PostgreSQL SKIP LOCKED for contended riders. This trades strict global nearest ordering under contention for throughput. A rider's uncommitted capacity cannot be consumed by a competing worker. Route planning considers an existing pending or active trip. Interleaving each trip's remaining stops preserves pickup precedence. Both drop distances must be within the configured extra distance over their solo routes. Pickup and drop proximity bound the search. This is a straight-line heuristic. Two assignments may change their best stop order as pings arrive. No route is enforced on the rider.

Every five seconds the optional surge monitor groups outstanding READY demand and free online slots into 0.02-degree cells. Demand above slots expands search to the maximum and caps retry delay at two seconds instead of eight. Zero supply has a null ratio. Recovery processes oldest orders first. Prices are unchanged.

## Payments, tracking and support

```mermaid
flowchart LR
 Raw[Raw JSON and timestamp] --> H[Fresh timestamp and HMAC]
 H --> D[Lock event key and compare hash]
 D -->|identical| A[Duplicate acknowledgement]
 D -->|new| O[Lock order and verify amount]
 O --> C[Commit webhook, payment, paid flag and event]
```

Malformed, stale or forged signatures fail. Reusing an event ID with changed bytes or paying an already paid order with a new event ID fails. No refund or settlement integration is included.

```mermaid
flowchart LR
 Rider -->|Redis MULTI| Geo[GEO, seen sorted set and expiring position]
 Geo --> Pub[Redis live channel]
 Outbox --> Pub
 Pub --> Subscribers[One subscriber per API process]
 Subscribers -->|local order or rider listeners| Snapshot[Authorized order snapshot]
 Snapshot -->|SSE| Customer
```

A ping avoids SQL. A live subscriber reads order data when it receives events. GEOSEARCH candidates are filtered by last-seen score and checked against an expiring position. Cleanup removes stale members in an atomic Lua batch. The location store uses the Redis GEO latitude range. A heartbeat and snapshot every 15 seconds repair missed Pub/Sub messages. Reconnect sends current state, without historical replay. Slow writers are disconnected. ETA uses a road multiplier and average speed, without traffic or kitchen prediction.

```mermaid
flowchart LR
 Question --> Scope[Authenticate and authorize order]
 Scope --> Facts[Status, history, location, ETA, payment, delay]
 Facts --> Tools[Allowlisted zero-argument tool selection]
 Tools --> Focus[Model returns one focus word]
 Focus --> Renderer[Render verified facts]
 Facts -->|timeout or no key| Renderer
```

Only selected scoped values are sent as tool results. The external service also receives the question. Enable a provider only with an appropriate privacy agreement. Free-form model text never becomes the answer. Incidents are deduplicated by order and reason when observed by support or stats, and expiration is recorded by the worker. Preparation over 20 minutes, ready with a rider over 10 minutes, and delivery over 30 minutes are operational thresholds. These signals do not prove the root cause.

## Boundaries and scaling

Use TLS, private database networks, unique secrets, bounded token lifetimes and evaluation isolation. Disable evaluation on normal deployments. The Redis minute counters use the actor ID or the socket IP for auth. Set edge throttling at the trusted proxy. Avoid logging authorization headers. Restrict administrative credentials and the dashboard.

Scale API and worker replicas independently. Watch lock wait, outbox age, worker heartbeat, GEO candidate counts and Redis memory. At larger volumes, partition by city, batch dashboard lookups, move reporting to read models, shard event channels and replace full fleet scans for zone summaries with incremental updates. Keep all slots of one rider and their orders within one transactional boundary. Load-test before claiming any sustained daily capacity.
