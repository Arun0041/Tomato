# Walkthrough for the engineering interview

Start with [orders.ts](apps/api/src/orders.ts), [dispatch.ts](apps/api/src/dispatch.ts) and the [SQL migration](apps/api/prisma/migrations/001/migration.sql). Follow an order from creation to delivery. The SQL below summarizes the relevant statements.

## 1. Why does a retry create only one order?

The customer provides an Idempotency-Key. We normalize aliases and total, validate fields and hash the resulting JSON. Within a transaction, pg_advisory_xact_lock serializes requests for the same customer and key. A previous hash match returns the existing order at its current status. A mismatch returns 409. The database also enforces a composite primary key. Order, items, initial history and key commit together. The 200-request test in [races.test.ts](apps/api/tests/concurrency/races.test.ts) checks this.

## 2. How can two workers compete safely?

Each takes the same order row lock first. The second waits, then sees the first worker's pending offer or assignment. The partial unique index is a second defense. An order keeps one assignment row for life.

```sql
SELECT id FROM orders WHERE id = $1 FOR UPDATE;
CREATE UNIQUE INDEX one_pending ON dispatch_offers(order_id)
WHERE status='PENDING';
```

## 3. What if a rider has one slot left?

Each offered order consumes a reservation immediately. Workers lock candidate rider rows in geographic order, skipping locked riders. One transaction increments reserved and inserts the offer. Accepting changes the category of the slot.

```sql
UPDATE riders SET reserved=reserved-1, occupied=occupied+1
WHERE id=$1 AND reserved>0 AND occupied<capacity;
```

The database check keeps both counts nonnegative and their sum at or below capacity. Cancellation locks the order first and releases the appropriate count. A second release sees a terminal order. See [helpers.ts](apps/api/tests/helpers.ts) for the independent comparison against actual pending and active rows.

## 4. What if acceptance arrives at second 31?

The handler checks ownership and locks the order, rider and offer. A conditional update stamps the same PostgreSQL clock instant used to check the deadline. At or after expiry the rider gets 409 OFFER_EXPIRED even with a stopped worker. The worker later frees the reservation and tries another rider. A timed-out rider is skipped for 60 seconds on that order.

## 5–6. What survives a crash?

[worker.ts](apps/api/src/worker.ts) polls a durable outbox. READY and its dispatch intent commit together. The offer and its expiry intent also commit together. A crash before commit rolls back both writes. A crash after commit leaves an event to publish. A crash after enqueue but before acknowledging the outbox can repeat work. Handlers recheck database state. BullMQ retries failures and the periodic oldest-first query recovers missed dispatch and expiry work.

## 7–8. Why Redis and how is offline detected?

A hundred riders pinging every five seconds produce about 20 writes per second at the API. Each ping updates a geo index, last-seen score, expiring coordinate and channel in a single Redis transaction. GEOSEARCH returns nearby IDs by distance. Freshness filtering happens before dispatch, and the key expires after 60 seconds. This makes cleanup timing independent of eligibility. The cleanup script removes obsolete spatial members and scores. Offline does not automatically transfer an already accepted delivery.

## 9–10. How do tracking and ETA work?

[tracking.ts](apps/api/src/tracking.ts) verifies ownership, sends an initial snapshot and listens on the local order and assigned-rider IDs. Each API process receives the same Redis messages. A browser reconnects with its bearer token to get a fresh snapshot. [routing.ts](apps/api/src/routing.ts) uses Haversine distances. Before pickup add the restaurant leg, after pickup use only the destination. Multiply kilometers by 1.3 and divide by 24 km/h, then convert to minutes and round up. Stale or missing positions give null. Delivered gives zero.

## 11. Could someone replay a payment?

[payments.ts](apps/api/src/payments.ts) compares an HMAC over the timestamp, dot and original bytes in constant time. The clock window is symmetric. The signed event ID is serialized and bound to those bytes. An identical fresh retry is acknowledged once more without another payment. Changed content conflicts. Amounts are integer minor units. The restaurant still has to accept the paid order.

## 12. Can support claim the order was delivered?

[support.ts](apps/api/src/support.ts) authorizes the requested order first. Six tool names have no arguments, so the model cannot switch order IDs. The model selects a focus after receiving scoped tool results. Server templates render the final facts. Invalid output, timeout or no key uses the deterministic path. A local HTTP provider fixture tests both success and fabricated text.

## 13. Can two orders travel together?

The planner tries interleavings of pickup and drop stops while preserving each trip's order. For two uncollected trips there are six possible interleavings. It rejects distant pickups, distant destinations and excessive added distance for either customer. It chooses the shortest remaining plan and uses each drop's cumulative distance for ETA. A rider with two commitments is skipped in batching mode.

## 14–15. What would change at 500,000 orders per day?

50,000 orders per day averages 0.58 orders per second and 500,000 averages 5.79. Peak meals, rider pings and live viewers dominate sizing. Measure p95 lock wait, time to first offer, accepted latency and queue depth by zone. Split worker queues and Redis GEO by city, keep database locality for rider reservations, and use connection pools. Replace repeated snapshot reads with a shared per-order projection, incrementally aggregate fleet metrics and use a routing service for traffic. The current single-city demonstration has approximate ETA, best-effort live events, a small dashboard reporting window and no refund or post-acceptance rescue workflow. Short local loads do not establish daily availability.
