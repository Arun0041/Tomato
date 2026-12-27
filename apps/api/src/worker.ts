import { refresh } from "./zones.js";
import { Worker } from "bullmq";
import { setTimeout as wait } from "node:timers/promises";
import { db, env, queue, redis, log, connection, close } from "./core.js";
import { dispatch, cleanup } from "./dispatch.js";

const worker = new Worker(
  "dispatch",
  async (job) => {
    log.info({ job_id: job.id, order_id: job.data.id }, "dispatch");
    await dispatch(job.data.id);
  },
  { connection, concurrency: env.DISPATCH_WORKER_CONCURRENCY },
);
worker.on("failed", (job, error) =>
  log.error({ job_id: job?.id, code: error.name }, "dispatch failed"),
);
worker.on("error", (error) => log.error({ code: error.name }, "queue error"));

async function publish() {
  const rows = await db.outbox.findMany({ take: 250, orderBy: { due: "asc" } });
  const jobs = rows.filter((e) =>
    ["dispatch", "retry", "expire"].includes(e.kind),
  );
  if (jobs.length)
    await queue.addBulk(
      jobs.map((e) => ({
        name: e.kind,
        data: { id: e.order_id },
        opts: { jobId: e.id, delay: Math.max(0, e.due.getTime() - Date.now()) },
      })),
    );
  const live = rows.filter((e) => !jobs.includes(e));
  if (live.length) {
    const pipe = redis.pipeline();
    for (const e of live) pipe.publish("live", e.kind + ":" + e.order_id);
    if ((await pipe.exec())?.some(([err]) => err))
      throw Error("publish failed");
  }
  if (rows.length)
    await db.outbox.deleteMany({
      where: { id: { in: rows.map((e) => e.id) } },
    });
}
async function reconcile() {
  await cleanup();
  if (env.ENABLE_SURGE_DISPATCH) await refresh();
  const missing = await db.$queryRaw<
    { id: string }[]
  >`SELECT o.id FROM orders o WHERE status='READY'
 AND next_try<clock_timestamp()-interval '3 seconds'
 AND NOT EXISTS(SELECT FROM assignments WHERE order_id=o.id)
 AND NOT EXISTS(SELECT FROM dispatch_offers WHERE order_id=o.id AND status='PENDING' AND expires>clock_timestamp())
 ORDER BY ready_at LIMIT 500`;
  if (missing.length)
    await queue.addBulk(
      missing.map(({ id }) => ({
        name: "recover",
        data: { id },
        opts: { jobId: "recover-" + id, removeOnFail: true },
      })),
    );
  await redis.set("worker", "up", "EX", 20);
}
let stopping = false,
  last = 0;
for (const sig of ["SIGTERM", "SIGINT"])
  process.once(sig, () => {
    stopping = true;
  });
while (!stopping) {
  try {
    if (Date.now() - last > 5000) {
      await reconcile();
      last = Date.now();
    }
    await publish();
  } catch (error) {
    log.error({ code: (error as Error).name }, "publisher unavailable");
    await wait(1000);
  }
  await wait(120);
}
await worker.close();
await close();
