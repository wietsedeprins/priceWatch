# Build context: repository root (see docker-compose.yml).

FROM node:22.24.0-alpine AS base
RUN npm install -g pnpm@10.28.0
WORKDIR /repo

FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
RUN pnpm --filter "@pricewatch/notification-worker..." run build
RUN pnpm --filter "@pricewatch/notification-worker" deploy --prod --legacy /out

FROM node:22.24.0-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3003
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3003/health/live >/dev/null || exit 1
CMD ["node", "dist/server.js"]
