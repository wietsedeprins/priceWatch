# PriceWatch OS - Claude Code Instructions

## Project

Automated product price monitoring with future commercial SaaS capabilities.
Goal: a self-contained platform that discovers products and offers daily, compares
total prices and alerts as soon as a configured threshold is reached.

Source of truth for the full specification:
`docs/spec/PriceWatch_OS_Technisch_Ontwikkelpakket_v1.0.pdf` (Dutch, v1.0, 17 Dec 2026).
Derived working docs live in `docs/` (see "Documentation map" below).

## Architecture

- TypeScript monorepo (pnpm workspaces), modular monolith + separate workers + MCP service
- Next.js + React frontend (responsive PWA, Dutch UI)
- Fastify backend API
- PostgreSQL 17 + Prisma
- Redis + BullMQ (Job Schedulers via `upsertJobScheduler`, never the legacy repeatable-job API)
- Playwright (only for accessible pages that require JavaScript)
- Zod for all external input validation
- MCP TypeScript SDK (`pricewatch-mcp`, STDIO locally, Streamable HTTP remotely)
- SMTP e-mail, Web Push (VAPID), Recharts, Caddy, Docker Compose

Target layout:

```
apps/{web,api,worker,notification-worker}
packages/{database,shared,discovery,price-engine,notifications,auth}
mcp/pricewatch-mcp
infrastructure/{docker,caddy,backups,scripts}
docs/  tests/integration/  tests/e2e/
```

## Initial configuration

- One initial user (data model is multi-user ready: everything personal is keyed on user_id)
- Maximum 25 active tracked products (enforced server-side: API, MCP and DB/transaction logic)
- Countries: BE, NL, DE, FR (search languages: BE nl+fr, NL nl, DE de, FR fr)
- Currency: EUR
- Timezone: Europe/Brussels
- Daily checks: 07:00 (DST-safe)
- Notifications: email and Web Push
- Default condition: NEW (USED/REFURBISHED as opt-in extensions)

## Development principles

1. Inspect before modifying.
2. Never destroy existing functionality.
3. Use strict TypeScript and Zod.
4. Use Decimal for financial values (never floating point for storage or comparison).
5. Use database migrations.
6. Keep API and MCP separated.
7. Never expose database credentials.
8. Never hardcode API keys.
9. Add tests for every feature.
10. Use structured logging.
11. Use idempotent queue jobs.
12. Use transactional outbox for notifications.
13. Enforce user-level data isolation.
14. Keep the system operational without Claude (ANTHROPIC_API_KEY is optional).

## Discovery rules

- Support BE, NL, DE and FR.
- Use configurable search providers behind the common `DiscoveryProvider` interface.
- Provider priority: Search API -> official feeds / retailer APIs -> JSON-LD -> Playwright.
- Respect website terms and access policies (robots, rate limits per domain).
- Never bypass CAPTCHA or authentication.
- Never invent missing prices or shipping costs.
- Reject uncertain product variants (conflicting EAN, capacity, size, ...).
- Store source URLs and timestamps (and country, stock status, extraction method).
- Tests use a mock provider; unit tests must never require paid APIs.

## Pricing

- Total price = product price + shipping + mandatory extra costs, for delivery in Belgium.
- Unknown shipping is `UNKNOWN`, never silently 0.
- Check VAT incl/excl, discount codes, free-shipping thresholds and deliverability to BE.

## Alerts

- Compare total purchase price.
- Unknown shipping cannot trigger a confirmed threshold alert.
- Only verified offers with a sufficient match score may alert (score alone is not enough).
- Prevent duplicate notifications (deterministic `dedupeKey`: user, product, offer, rule type, price level).
- Create alerts and outbox events in the same transaction.
- Keep delivery logs.
- Retry safely (idempotency keys per notification delivery).

## MCP

- Communicate through backend API.
- No direct database access.
- Validate all tool input.
- Authenticate remote requests (HTTPS only, validate Origin/Host, scoped rotatable API keys or OAuth).
- Log important mutations.
- No arbitrary shell execution.

## Git workflow

- Work on feature branches (in this cloud environment: `claude/hopeful-cannon-j4ohvb`).
- Never force push or reset user changes.
- Run tests before committing.
- Commit completed sprint milestones.
- Never push without permission (except to the designated session branch above).
- Never commit secrets (`.env`, keys, VAPID private key).

## Commands

Requirements: Node.js 22 LTS (`.nvmrc`), pnpm 10.28 (`packageManager`), Docker.

```bash
pnpm install                 # also runs `prisma generate` (root postinstall)
cp .env.example .env         # local defaults work out of the box
pnpm docker:dev:up           # PostgreSQL 17 + Redis 7 on 127.0.0.1 (docker-compose.dev.yml)
pnpm db:migrate              # prisma migrate dev (create/apply migrations locally)
pnpm dev                     # web :3000, api :3001, worker :3002, notification-worker :3003

pnpm lint && pnpm typecheck && pnpm test   # must pass before every commit
pnpm test:integration        # needs docker:dev:up; real PostgreSQL/Redis/BullMQ
pnpm build                   # all packages + apps (Next.js standalone)
pnpm format                  # prettier

pnpm --filter @pricewatch/mcp dev          # MCP server on STDIO (dev)
bash tests/e2e/stack.sh up && pnpm --filter @pricewatch/e2e-tests test   # E2E (prod stack)
bash tests/e2e/stack.sh down
infrastructure/scripts/preflight.sh        # check a production .env
docker compose --profile migrate build     # production images (+ migrate job)
docker compose --profile migrate run --rm migrate   # production migrations (separate step)
```

## Conventions (established in Sprint 0)

- Packages are ESM, `@pricewatch/<name>`. Workspace packages export `src/*.ts` under the
  `development` condition (dev/tests/typecheck need no build) and `dist/` otherwise.
  Relative imports use `.js` extensions (NodeNext).
- Prisma **7.10.1 pinned** (`prisma` in root devDependencies, `@prisma/client` +
  `@prisma/adapter-pg` in `packages/database`). Generator `prisma-client` outputs to
  `packages/database/src/generated` (gitignored). DB URL lives in `prisma.config.ts`.
  `.pnpmfile.cjs` strips the optional peers of `@prisma/client` to keep images lean.
- Env vars are validated with Zod via `loadEnv()` from `@pricewatch/shared`; never read
  `process.env` directly in app code.
- Logging: pino via `createLogger()` (JSON in production, `LOG_PRETTY=true` locally,
  secrets redacted). MCP logs to stderr (stdout carries the STDIO protocol).
- API errors: throw `AppError` subclasses from `@pricewatch/shared`; the central handler
  maps them to `{ error: { code, message, details?, requestId } }`. Zod errors -> 400.
- Health: API `/api/health` (deps, 503 when degraded) and `/api/health/live`; workers and
  MCP serve `/health` and `/health/live` on an internal port.
- Auth (Sprint 1): `Authorization: Bearer` with session tokens (`pws_`) or scoped API keys
  (`pwk_`); only SHA-256 hashes are stored. Routes default to scope `read` (GET) / `write`
  (mutations); set `config: { scope: "admin" }` or `config: { public: true }` explicitly.
  Always load personal data through `userId`-filtered queries (`findOwned` pattern) and
  return 404 for other users' resources.
- Every mutation writes an audit row via `writeAudit(tx, actor, ...)` in the same transaction.
- Money in/out of the API: strings with 2 decimals (`moneySchema`, `decimalToString`).
- Admin CLI: `pnpm --filter @pricewatch/api cli <user:create|user:password|apikey:create|apikey:list|apikey:revoke>`.
- Integration tests run against a fresh `<db>_test` database (global setup runs
  `prisma migrate deploy`); use helpers in `tests/integration/helpers.ts`.
- Apps take their dependencies via injection (`buildApp({ logger, checks })`) so unit tests
  run without infrastructure.
- Discovery (Sprint 2): `@pricewatch/discovery` is database-free; the worker persists
  (`apps/worker/src/discovery`). All third-party HTTP goes through `PoliteFetcher`
  (domain policy/SSRF, robots.txt, per-domain rate limit, CAPTCHA/login stop). Prices are
  decimal strings; exact arithmetic via `addMoney`/`compareMoney` (integer cents). Unknown
  shipping = `shippingCost: null`. Persist idempotently with `runKey`. Tests inject `fetchImpl`/
  `resolveHost`; never hit the network or paid APIs. Worker CLI: `discover`, `feed:*`, `shipping:*`.
- Price engine (Sprint 3): `@pricewatch/price-engine` is pure (eligibility, exact % math,
  rule evaluation, `buildDedupeKey`); the worker loads/stores (`apps/worker/src/price-check`).
  Queue contract (job names, job-id builders, payload schemas) lives in `@pricewatch/shared`
  (`jobs.ts`); job ids never contain `:`. One `price_checks` row per job id (`checkKey`);
  alerts + alert_events + outbox_events + check result in one transaction under
  `pg_advisory_xact_lock`. Only `alertEligible` observations count (verified, known shipping).
  Daily schedulers: `daily-check_<userId>` with the user's `tz`; DST tests use `getNextMillis`.
  Worker CLI also: `check`, `schedulers:list`, `schedulers:sync`.
- Notifications (Sprint 4): `@pricewatch/notifications` is database-free (templates, senders,
  memory senders for tests); the notification-worker (`apps/notification-worker/src/deliver.ts`)
  writes one `notification_logs` row per delivery with a unique `deliveryKey`, claims it before
  sending and never resends `SENT`. Outbox event types live in `OUTBOX_EVENTS` (shared). Only the
  notification-worker reads `VAPID_PRIVATE_KEY`/SMTP secrets. Push endpoints must match the
  push-service allowlist. The browser never calls the API directly: Next.js route handlers (BFF)
  use the httpOnly `pw_session` cookie and `rejectCrossSite()` (Origin + JSON); the API rejects
  cross-site Origins on mutations. Tests use `MemoryEmailSender`/`MemoryPushSender` or the
  `smtp-server` mock; never real SMTP or push services.
- Dashboard & MCP (Sprint 5): read models for the dashboard and MCP live in
  `apps/api/src/services/insights.ts` (`price-series`, `reports/savings`, `search-sources`,
  `search-status`, `system/status`). Web pages are server components using `apiGet()`
  (redirects to /login, 404 for foreign ids); client mutations go through the allowlisted BFF
  proxy `/api/pw/*` (`lib/proxy-routes.ts` - add new browser calls there). Charts: Recharts,
  data pivoted by `toChartRows()`; numbers are only converted for plotting. The MCP server
  (`createMcpServer(api)`) registers exactly `TOOL_NAMES` (16); HTTP transport authenticates each
  caller's own `pwk_` key via `/api/auth/me` and never uses a server-wide key. Advice about the
  best offer uses `bestVerifiedOffer` (verified, known shipping), never `bestOffer` alone.
- Docker: multi-stage, `pnpm deploy --prod`, non-root `node` user, read-only root FS,
  `init: true`, healthchecks, resource limits. Only Caddy publishes ports.
- Production (Sprint 6): images pinned to exact versions (bump deliberately, also in CI).
  Compose networks: `backend` is `internal` (no internet for postgres/redis/api/web/mcp);
  only worker, notification-worker and caddy join `egress`. App containers `cap_drop: ALL`.
  Redis requires `REDIS_PASSWORD`, runs AOF + RDB with `noeviction` (BullMQ). The visitor IP
  travels Caddy `X-Real-IP` -> web `callApi()` -> API `X-Forwarded-For`, trusted only from
  private networks (`API_TRUST_PROXY`); never set `trustProxy: true`. Prisma connection errors
  map to 503. Maintenance schedulers (`sync-schedulers`, `retention` 03:30, `reconcile-outbox`)
  are ensured by the worker at start and every 5 min (`ensureMaintenanceSchedulers`, create
  only when missing/changed). Retention only deletes rows in a final state, in batches; price
  history is kept by default; outbox retention must stay <= notification-log retention.
  Ops scripts: `infrastructure/scripts/preflight.sh` (.env check, never prints secrets),
  `infrastructure/scripts/monitor.sh`, `infrastructure/backups/{backup,restore,restore-test}.sh`
  (pg_dump via the postgres container, AES-256 with a passphrase file, checksum). E2E:
  `tests/e2e` (Playwright 1.63.0) against the production stack (`tests/e2e/stack.sh up|down`,
  compose project `pricewatch-e2e`, env via `PRICEWATCH_ENV_FILE`); CI runs it plus a
  backup/restore test. Docs: `FINAL_INSTALLATION.md`, `PRODUCTION_CHECKLIST.md`,
  `SECURITY_AUDIT.md`, `OPERATIONS_MANUAL.md`.

## Sprint status

| Sprint                  | Scope                                                              | Status |
| ----------------------- | ------------------------------------------------------------------ | ------ |
| 0 - Foundation          | Monorepo, Docker, PostgreSQL, Redis, TypeScript, Prisma, base docs | Done   |
| 1 - Backend & Database  | Data model, auth, product management, API, price rules             | Done   |
| 2 - Discovery Engine    | Providers, BE/NL/DE/FR, matching, price processing                 | Done   |
| 3 - Price Engine        | Scheduler, price history, threshold checks, alerts                 | Done   |
| 4 - Notifications & PWA | SMTP, Web Push, service worker, notification management            | Done   |
| 5 - Dashboard & MCP     | Dashboard, charts, product management, 16 MCP tools                | Done   |
| 6 - Production          | Security, backups, monitoring, VPS, E2E tests                      | Done   |

Sprint prompts: `docs/SPRINTS.md`. Recommended: do Sprint 0 + 1 first; build and test the
discovery engine (highest risk) in isolation before the rest depends on it.

## Documentation map

- `docs/ARCHITECTURE.md` - components, containers, country profiles, daily schedule
- `docs/DATABASE.md` - entities, relations, reference Prisma schema, implementation rules
- `docs/API.md` - backend endpoints (Sprint 1 scope)
- `docs/MCP.md` - MCP tools, resources, prompts, transport and security
- `docs/SECURITY.md` - security principles and pre-production checklist
- `docs/DEPLOYMENT.md` - local (Mac) and VPS installation, Docker, Caddy, backups
- `docs/TESTING.md` - testing strategy and the 18 acceptance tests
- `docs/SPRINTS.md` - sprint planning and prompts
- `docs/FINAL_INSTALLATION.md` - production installation on the VPS, step by step
- `docs/PRODUCTION_CHECKLIST.md` - checklist before trusting a production install
- `docs/SECURITY_AUDIT.md` - Sprint 6 audit: findings, fixes, residual risks
- `docs/OPERATIONS_MANUAL.md` - operations: schedule, logs, CLI, retention, backup/restore, incidents

## Completion report

Report implemented functionality, changed files, migrations,
tests and results, Docker status, known issues and next sprint.
Do not claim tests passed without running them.
