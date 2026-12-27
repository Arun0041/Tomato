import { app } from "./app.js";
import { env, log, close } from "./core.js";
const server = app.listen(env.PORT, () =>
  log.info({ port: env.PORT }, "listening"),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    server.close(() => void close());
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  });
