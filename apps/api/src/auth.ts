import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import { Role } from "@prisma/client";
import { z } from "zod";
import type { RequestHandler, Express } from "express";
import {
  db,
  env,
  check,
  Fault,
  uuid,
  point,
  type Actor,
  redis,
} from "./core.js";
const derive = promisify(scrypt);
export async function password(
  input: string,
  salt = randomBytes(16).toString("hex"),
) {
  return (
    salt + "." + ((await derive(input, salt, 64)) as Buffer).toString("hex")
  );
}
function sign({ id, role }: Actor) {
  return jwt.sign({ role }, env.JWT_SECRET, {
    subject: id,
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
    issuer: "tomato",
  });
}
export const authenticate: RequestHandler = (req, res, next) => {
  try {
    const token = req.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? "";
    const claims = z
      .object({ sub: uuid, role: z.enum(Role), exp: z.number() })
      .parse(
        jwt.verify(token, env.JWT_SECRET, {
          algorithms: ["HS256"],
          issuer: "tomato",
        }),
      );
    req.expires = claims.exp * 1000;
    req.actor = { id: claims.sub, role: claims.role };
  } catch {
    throw new Fault(401, "UNAUTHORIZED");
  }
  next();
};
export const allow =
  (...roles: Role[]): RequestHandler =>
  (req, res, next) => {
    check(roles.includes(req.actor.role));
    next();
  };
export const credentials = z.strictObject({
  email: z.email().toLowerCase(),
  password: z.string().min(12).max(128),
});
const count = z.int().min(0).max(1000);
export const actors = z.strictObject({
  riders: count,
  customers: count,
  restaurants: count,
  near: point,
  rider_capacity: z.int().min(1).max(20).default(2),
});
export function publicRoutes(app: Express) {
  app.post("/api/auth/register", async (req, res) => {
    const input = credentials.parse(req.body);
    const user = await db.user.create({
      data: {
        email: input.email,
        password: await password(input.password),
        role: "CUSTOMER",
      },
    });
    res.status(201).json({ id: user.id, token: sign(user) });
  });
  app.post("/api/auth/login", async (req, res) => {
    const input = credentials.parse(req.body);
    const user = await db.user.findUnique({ where: { email: input.email } });
    const actual = await password(
      input.password,
      user?.password?.split(".")[0],
    );
    check(
      user?.password &&
        timingSafeEqual(Buffer.from(user.password), Buffer.from(actual)),
      401,
      "INVALID_CREDENTIALS",
    );
    res.json({ id: user.id, role: user.role, token: sign(user) });
  });
  app.post("/api/eval/actors", async (req, res) => {
    check(env.ENABLE_EVAL_ENDPOINTS, 404, "NOT_FOUND");
    const input = actors.parse(req.body);
    function generate(n: number, role: Role) {
      return Array.from({ length: n }, () => ({ id: randomUUID(), role }));
    }
    const riders = generate(input.riders, "RIDER"),
      restaurants = generate(input.restaurants, "RESTAURANT"),
      customers = generate(input.customers, "CUSTOMER");
    const capacity = input.rider_capacity;
    const near = ({ id }: Actor) => ({
      id,
      lat: Math.min(
        85.051128,
        Math.max(-85.051128, input.near.lat + (Math.random() - 0.5) * 0.006),
      ),
      lng: Math.max(
        -180,
        Math.min(180, input.near.lng + (Math.random() - 0.5) * 0.006),
      ),
    });
    const positions = riders.map(near);
    await db.$transaction([
      db.user.createMany({ data: [...riders, ...restaurants, ...customers] }),
      db.restaurant.createMany({ data: restaurants.map(near) }),
      db.rider.createMany({ data: riders.map(({ id }) => ({ id, capacity })) }),
    ]);
    const batch = redis.multi();
    for (const { id, lng, lat } of positions)
      batch
        .geoadd("geo", lng, lat, id)
        .zadd("seen", Date.now(), id)
        .set(
          "pos:" + id,
          JSON.stringify({ lat, lng }),
          "EX",
          env.RIDER_OFFLINE_SECONDS,
        );
    if (positions.length) await batch.exec();
    const issue = (user: Actor) => ({ id: user.id, token: sign(user) });
    res.json({
      riders: riders.map((r) => ({ ...issue(r), capacity })),
      restaurants: restaurants.map(issue),
      customers: customers.map(issue),
    });
  });
}
