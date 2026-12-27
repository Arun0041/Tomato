import { simulation, signed, base } from "../apps/api/src/simulation.js";
import { close } from "../apps/api/src/core.js";
try {
  console.log(await simulation().run());
} finally {
  await close();
}
