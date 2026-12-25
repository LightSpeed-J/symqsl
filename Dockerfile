# Pinned to a digest (TODO-073 (5)); Dependabot proposes newer ones. Keep both FROM lines the same.
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts: the build needs only tsc (security-critic, G6 review 2026-11-15).
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Listen on every interface inside the container (the server's own default is 127.0.0.1, TODO-061);
# which host interfaces reach it is decided by `docker run -p`.
ENV HOST=0.0.0.0
# Because it listens on every interface, the image requires signed requests (the server's own
# default is observation, TODO-093): it does not start without PUBLIC_AUTHORITY (the host[:port]
# clients use, e.g. -e PUBLIC_AUTHORITY=localhost:3000 when only this machine uses it). To try it
# without signatures, pass -e AUTH_MODE=observation explicitly (the server then warns at startup).
ENV AUTH_MODE=required
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/dist ./dist
# The read-only browser UI (TODO-031), served by the API from <app>/web.
COPY web ./web
# The account registry's SQLite file (ACCOUNT_REGISTRY_DB_PATH, default ./data/accounts.sqlite) is
# the server's first persistent state (TODO-028) — mount a volume here in production so it survives
# container restarts; accountRegistry.ts also creates this directory itself on first run.
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME ["/app/data"]
# Run as the image's unprivileged user, not root (security-critic, G6 review 2026-11-15).
USER node

EXPOSE 3000
CMD ["node", "dist/index.js"]
