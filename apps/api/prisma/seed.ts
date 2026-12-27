import { credentials, password } from "../src/auth.js";
import { db, close } from "../src/core.js";
const input = credentials.parse({
  email: process.env.ADMIN_EMAIL,
  password: process.env.ADMIN_PASSWORD,
});
try {
  await db.user.create({
    data: {
      email: input.email,
      password: await password(input.password),
      role: "ADMIN",
    },
  });
} finally {
  await close();
}
