import type { RequestHandler } from "express";
import { env, redis, Fault } from "./core.js";
export function limit(bucket: string, max: number): RequestHandler {
  return async (req, res, next) => {
    if (env.ENABLE_RATE_LIMITING) {
      const key = "limit:" + bucket + ":" + (req.actor?.id ?? req.ip);
      const left = Number(
        await redis.eval(
          `local count=redis.call('INCR',KEYS[1])
 if count==1 then redis.call('EXPIRE',KEYS[1],60) end
 if count>tonumber(ARGV[1]) then return redis.call('TTL',KEYS[1]) end
 return -1`,
          1,
          key,
          max,
        ),
      );
      if (left >= 0) {
        res.set("Retry-After", String(Math.max(1, left)));
        throw new Fault(429, "RATE_LIMITED");
      }
    }
    next();
  };
}
