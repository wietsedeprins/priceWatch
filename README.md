# PriceWatch OS

Zelfstandig prijsmonitoringsplatform dat dagelijks producten en aanbiedingen ontdekt in
**België, Nederland, Duitsland en Frankrijk**, totale aankoopprijzen (levering in België)
vergelijkt en waarschuwt via **e-mail en Web Push** zodra een ingestelde drempel bereikt wordt.
Beheer kan ook via Claude (eigen MCP-server).

> **Status:** Sprints 0–6 afgerond: discovery (BE/NL/DE/FR), prijsengine met dagelijkse
> controle om 07:00, e-mail en Web Push, dashboard, MCP-server (16 tools) en productiehardening
> (back-ups, monitoring, E2E-tests). Productie-installatie: [docs/FINAL_INSTALLATION.md](docs/FINAL_INSTALLATION.md).

## Snel starten (lokaal)

Vereist: Node.js 22, pnpm 10, Docker.

```bash
pnpm install
cp .env.example .env
pnpm docker:dev:up
pnpm db:migrate
pnpm dev
```

Dashboard: http://localhost:3000 · API: http://localhost:3001/api/health

| Commando                | Doel                                     |
| ----------------------- | ---------------------------------------- |
| `pnpm dev`              | Alle apps in ontwikkelmodus              |
| `pnpm lint`             | ESLint                                   |
| `pnpm typecheck`        | TypeScript (strict)                      |
| `pnpm test`             | Unittests (geen infrastructuur nodig)    |
| `pnpm test:integration` | Integratietests tegen PostgreSQL + Redis |
| `pnpm build`            | Productiebuild van alle pakketten        |
| `pnpm db:migrate`       | Prisma-migraties (lokaal)                |

Productie: zie [Deployment](docs/DEPLOYMENT.md).

## Structuur

```
apps/web                    Next.js dashboard (PWA, Nederlands)
apps/api                    Fastify backend API
apps/worker                 Prijscontroles (BullMQ)
apps/notification-worker    E-mail en Web Push (BullMQ)
packages/shared             Env-validatie (Zod), logging (pino), fouten, Redis, health
packages/database           Prisma 7 schema, migraties en client
packages/discovery          Discovery-providers (Sprint 2)
packages/price-engine       Prijsberekening en drempels (Sprint 3)
packages/notifications      Notificatiekanalen (Sprint 4)
packages/auth               Authenticatie (Sprint 1)
mcp/pricewatch-mcp          MCP-server voor Claude
infrastructure/             Caddy, Docker, back-ups, scripts
tests/integration           Integratietests
```

## Configuratie

| Onderdeel     | Keuze                                                  |
| ------------- | ------------------------------------------------------ |
| Landen        | BE / NL / DE / FR                                      |
| Zoekmethode   | Automatische discovery via configureerbare providers   |
| Frequentie    | Dagelijks om 07:00 (Europe/Brussels) + "Controleer nu" |
| Notificaties  | E-mail en Web Push                                     |
| Productlimiet | 25 actieve producten                                   |
| Ambitie       | Personal-commercial, multi-user voorbereid             |
| Valuta / taal | EUR, Nederlands dashboard                              |
| Hosting       | Europese VPS, Docker Compose                           |
| Claude        | Eigen MCP-server (Claude Code en Claude Desktop)       |

## Stack

TypeScript monorepo (pnpm) · Next.js PWA · Fastify · PostgreSQL 17 + Prisma · Redis + BullMQ ·
Playwright · Zod · MCP TypeScript SDK · Caddy · Docker Compose

## Documentatie

- [Specificatie (PDF)](docs/spec/PriceWatch_OS_Technisch_Ontwikkelpakket_v1.0.pdf)
- [Architectuur](docs/ARCHITECTURE.md)
- [Database](docs/DATABASE.md)
- [API](docs/API.md)
- [MCP](docs/MCP.md)
- [Security](docs/SECURITY.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Installatie productie](docs/FINAL_INSTALLATION.md)
- [Productiechecklist](docs/PRODUCTION_CHECKLIST.md)
- [Security audit](docs/SECURITY_AUDIT.md)
- [Operationeel handboek](docs/OPERATIONS_MANUAL.md)
- [Testing](docs/TESTING.md)
- [Sprints](docs/SPRINTS.md)
- [Claude Code-instructies](CLAUDE.md)
