FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
FROM base AS build
RUN npm install -g pnpm@10.28.2
COPY . .
RUN pnpm install --frozen-lockfile && pnpm generate && pnpm build
FROM base
COPY --from=build --chown=node:node /app /app
USER node
CMD ["node","dist/apps/api/src/server.js"]
