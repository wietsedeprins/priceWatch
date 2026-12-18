# One-shot database migration job: `docker compose --profile migrate run --rm migrate`.
# Migrations are a separate deployment step; application containers never migrate on start.

FROM node:22.24.0-alpine
RUN npm install -g pnpm@10.28.0
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
USER node
WORKDIR /repo/packages/database
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]
