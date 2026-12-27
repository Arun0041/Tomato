import { simulation, signed, base } from "../apps/api/src/simulation.js";
import { close } from "../apps/api/src/core.js";
try {
  const { body, signature } = signed(process.argv[2], Number(process.argv[3]));
  const response = await fetch(base + "/api/payments/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Signature": signature },
    body,
  });
  console.log(response.status, await response.text());
  if (!response.ok) process.exitCode = 1;
} finally {
  await close();
}
