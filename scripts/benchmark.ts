import { simulation, signed, base } from "../apps/api/src/simulation.js";
import { close } from "../apps/api/src/core.js";
try {
  console.log(await simulation(300, 100, true).run());
} finally {
  await close();
}
