# syntax=docker/dockerfile:1
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:26-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# The read-only browser UI (TODO-031), served by the API from <app>/web.
COPY web ./web
# The account registry's SQLite file (ACCOUNT_REGISTRY_DB_PATH, default ./data/accounts.sqlite) is
# the server's first persistent state (TODO-028) — mount a volume here in production so it survives
# container restarts; accountRegistry.ts also creates this directory itself on first run.
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000
CMD ["node", "dist/index.js"]
