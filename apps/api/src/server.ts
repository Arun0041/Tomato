import { app } from "./app.js";
import { env, log, close } from "./core.js";
const server = app.listen(env.PORT, process.env.HOST ?? "127.0.0.1", () =>
  log.info({ port: env.PORT }, "listening"),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    server.close(() => void Promise.all([subscriber.quit(), close()]));
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  });

import { subscriber } from "./tracking.js";
