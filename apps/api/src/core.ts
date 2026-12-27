import "dotenv/config";
import { PrismaClient, Prisma, Role } from "@prisma/client";
import { Redis } from "ioredis";
import { Queue } from "bullmq";
import pino from "pino";
import { z } from "zod";
import { createHash } from "node:crypto";
const positive = z.coerce.number().positive();
const flag = z.enum(["true", "false"]).transform((v) => v === "true");
export const env = z
  .object({
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    JWT_SECRET: z.string().min(32),
    JWT_EXPIRES_IN: z.string().default("24h"),
    WEBHOOK_SECRET: z.string().min(16),
    WEBHOOK_TOLERANCE_SECONDS: positive.default(300),
    PORT: positive.default(3000),
    ENABLE_EVAL_ENDPOINTS: flag.default(false),
    DISPATCH_WORKER_CONCURRENCY: positive.int().default(10),
    OFFER_TIMEOUT_SECONDS: positive.default(30),
    RIDER_OFFLINE_SECONDS: positive.default(60),
    DISPATCH_RADIUS_KM: positive.default(3),
    DISPATCH_MAX_RADIUS_KM: positive.default(10),
    ENABLE_ORDER_BATCHING: flag.default(true),
    MAX_BATCH_DETOUR_KM: positive.default(2),
    ENABLE_SURGE_DISPATCH: flag.default(true),
    ENABLE_RATE_LIMITING: flag.default(true),
    ROAD_FACTOR: positive.default(1.3),
    SPEED_KMH: positive.default(24),
    AI_API_KEY: z.string().optional(),
    AI_BASE_URL: z.string().optional(),
    AI_MODEL: z.string().optional(),
    CORS_ORIGIN: z.string().optional(),
    LOG_LEVEL: z.string().default("info"),
  })
  .parse(process.env);
export const log = pino({ level: env.LOG_LEVEL });
export const db = new PrismaClient({
  transactionOptions: { maxWait: 15000, timeout: 15000 },
});
export type Tx = Prisma.TransactionClient;
export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
export const connection = { url: env.REDIS_URL, maxRetriesPerRequest: null };
export const queue = new Queue("dispatch", {
  connection,
  defaultJobOptions: {
    attempts: 6,
    backoff: { type: "exponential", delay: 500 },
    removeOnComplete: true,
    removeOnFail: 100,
  },
});
export class Fault extends Error {
  constructor(
    public status: number,
    public code: string,
    message = code.replaceAll("_", " ").toLowerCase(),
  ) {
    super(message);
  }
}
export function check(
  test: unknown,
  status = 403,
  code = "FORBIDDEN",
  message?: string,
): asserts test {
  if (!test) throw new Fault(status, code, message);
}
export const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export const point = z.strictObject({
  lat: z.number().min(-85.051128).max(85.051128),
  lng: z.number().min(-180).max(180),
});
export const uuid = z.uuid().transform((s) => s.toLowerCase());
export type Actor = { id: string; role: Role };
declare global {
  namespace Express {
    interface Request {
      actor: Actor;
      requestId: string;
      expires: number;
      raw?: Buffer;
    }
  }
}
export async function close() {
  await queue.close();
  await redis.quit();
  await db.$disconnect();
}
