# Deployment

> Afgeleid uit spec §6, §9 en §10. Sinds Sprint 0 zijn de echte bestanden de bron van waarheid:
> `docker-compose.yml`, `docker-compose.dev.yml`, de `Dockerfile` per app,
> `infrastructure/docker/migrate.Dockerfile` en `infrastructure/caddy/Caddyfile`.

## Lokaal (Mac, Apple Silicon)

Vereist: Docker Desktop, Git, Node.js 22 LTS, pnpm 10 (`corepack enable` of `npm i -g pnpm@10.28.0`),
Claude Code.

```bash
node --version && pnpm --version && docker compose version && claude --version
```

```bash
pnpm install                 # installeert alles en genereert de Prisma-client
cp .env.example .env         # standaardwaarden werken lokaal meteen
pnpm docker:dev:up           # PostgreSQL + Redis in Docker (alleen op 127.0.0.1)
pnpm db:migrate              # migraties toepassen (prisma migrate dev)
pnpm dev                     # alle apps met hot reload
```

Eerste gebruiker en een API-sleutel voor de MCP-server (zie [API.md](API.md#beheer-cli)):

```bash
echo 'een-sterk-wachtwoord' | pnpm --filter @pricewatch/api cli user:create --email jij@example.be --admin
pnpm --filter @pricewatch/api cli apikey:create --email jij@example.be --name mcp
```

| Onderdeel                  | Lokale URL                        |
| -------------------------- | --------------------------------- |
| Dashboard                  | http://localhost:3000             |
| API                        | http://localhost:3001             |
| API Health                 | http://localhost:3001/api/health  |
| Worker health              | http://localhost:3002/health      |
| Notification-worker health | http://localhost:3003/health      |
| MCP                        | STDIO (HTTP in de productiestack) |
| PostgreSQL / Redis         | 127.0.0.1:5432 / 127.0.0.1:6379   |

MCP lokaal: kopieer `.mcp.json.example` naar `.mcp.json`, voer `pnpm build` uit en controleer
met `claude mcp list` en `/mcp`. In Sprint 0 bestaat alleen `get_system_status`
("Toon mijn PriceWatch systeemstatus.").

Push activeren (vanaf Sprint 4): dashboard via HTTPS (localhost is uitzondering) → Instellingen
→ Notificaties → Push activeren → testmelding. Op iPhone/iPad moet de PWA op het beginscherm staan.

## Discovery configureren (Sprint 2)

Zonder zoek-API (`SEARCH_PROVIDER` leeg = `none`) controleert de worker gekende
aanbiedingspagina's en geconfigureerde feeds. Lokaal testen zonder netwerk: `SEARCH_PROVIDER=mock`
(geweigerd in productie). Nieuwe webshops ontdekken: `SEARCH_PROVIDER=brave` met een eigen
`SEARCH_API_KEY` (Brave Search API) in `.env`. Zet in `DISCOVERY_USER_AGENT` een contact-URL.

```bash
# Discovery voor één gevolgd product (zonder opslag: --dry-run)
pnpm --filter @pricewatch/worker cli discover <trackedProductId> --dry-run
# Officiële productfeed (HTTPS, Google-Merchant-formaat) + optionele verzendkosten naar BE
pnpm --filter @pricewatch/worker cli feed:add <naam> <https-url> "<retailer>" BE 4.95 50.00
pnpm --filter @pricewatch/worker cli feed:list
# Verzendvoorwaarden naar België voor een retailerdomein (kost, gratis vanaf)
pnpm --filter @pricewatch/worker cli shipping:set coolblue.be 0.00
```

Prijscontroles en planning (Sprint 3):

```bash
# Volledige controle van één product (discovery + opslag + alertregels), buiten de wachtrij
pnpm --filter @pricewatch/worker cli check <trackedProductId>
# Dagelijkse Job Schedulers tonen / meteen synchroniseren met de gebruikersinstellingen
pnpm --filter @pricewatch/worker cli schedulers:list
pnpm --filter @pricewatch/worker cli schedulers:sync
```

De worker maakt de schedulers zelf aan bij het starten en houdt ze elke 5 minuten in lijn met
`user_settings` (`dailyCheckTime`, `timezone`). `PRICE_CHECK_LOCK_TTL_MS` (standaard 30 min)
begrenst hoelang één controle een product vergrendelt.

In Docker: `docker compose exec worker node dist/cli.js <commando>`. Playwright zit niet in de
standaard worker-image; `DISCOVERY_PLAYWRIGHT_ENABLED=true` vereist een image met Chromium
(nog niet meegeleverd: bekende beperking). Zonder Playwright worden JavaScript-only pagina's overgeslagen en gelogd.

## Meldingen configureren (Sprint 4)

In `.env` (alleen de notification-worker gebruikt SMTP-gegevens en de VAPID private key):

```bash
SMTP_HOST=smtp.jouwprovider.be
SMTP_PORT=587            # STARTTLS (verplicht); of 465 met SMTP_SECURE=true
SMTP_USER=...
SMTP_PASSWORD=...
SMTP_FROM="PriceWatch <alerts@jouwdomein.be>"
```

VAPID-sleutels eenmalig genereren en bewaren (wisselen maakt alle bestaande toestellen ongeldig):

```bash
npx web-push generate-vapid-keys
```

Zet `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` en `VAPID_SUBJECT` (`mailto:` of `https:`) samen;
de worker weigert te starten met een half ingevulde set. `APP_URL` moet de publieke HTTPS-URL
zijn (links in e-mails, Origin-controle). Pushmeldingen vereisen HTTPS (lokaal werkt
`http://localhost`). Op iPhone/iPad werkt Web Push enkel nadat PriceWatch aan het beginscherm is
toegevoegd (iOS 16.4+).

Lokaal testen zonder echte mailserver: een SMTP-testserver (bv. Mailpit) op `localhost:1025` met
`SMTP_INSECURE=true` (niet toegelaten in productie). Zonder SMTP/VAPID blijft de rest werken;
leveringen worden dan als "niet geconfigureerd" gelogd.

Gebruik: aanmelden op `/login`, daarna `/meldingen` → "Pushmeldingen inschakelen" en
"Testmelding sturen". Dagrapport inschakelen: `PATCH /api/settings { "dailyReport": true }`
(verstuurd ±90 minuten na de dagelijkse controle).

## MCP-server (Sprint 5)

- Lokaal (Claude Code, STDIO): `.mcp.json.example` → `.mcp.json`, met een eigen API-sleutel
  (`apikey:create --scopes read,write`).
- VPS: de container `mcp` draait met `MCP_TRANSPORT=http` achter Caddy op `https://<domein>/mcp`.
  Zet `APP_URL` correct (bepaalt de toegestane Host en Origin) of stel `MCP_ALLOWED_HOSTS` en
  `MCP_ALLOWED_ORIGINS` expliciet in. Elke client krijgt een eigen sleutel:

```bash
docker compose run --rm api node dist/cli.js apikey:create --email jij@example.be --name claude-laptop --scopes read,write
claude mcp add --transport http --scope user pricewatch https://pricewatch.example.be/mcp \
  --header "Authorization: Bearer pwk_..."
```

Intrekken: `apikey:revoke` (binnen een minuut geweigerd door de MCP-server).

## Productie (Europese VPS)

De volledige, geteste procedure staat in **[FINAL_INSTALLATION.md](FINAL_INSTALLATION.md)**
(server, `.env` + `preflight.sh`, bouwen, migreren, eerste gebruiker, back-ups, monitoring,
updates). Daarna [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md) en voor de dagelijkse werking
[OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md).

| Onderdeel          | Specificatie                   |
| ------------------ | ------------------------------ |
| CPU / RAM / opslag | 4 vCPU / 8 GB / 160 GB NVMe    |
| OS                 | Ubuntu Server 24.04 LTS        |
| Containers         | Docker Engine + Compose-plugin |
| SSL                | Caddy (automatisch HTTPS)      |
| Back-up            | Versleutelde externe opslag    |

`DATABASE_URL` en `REDIS_URL` worden in `docker-compose.yml` afgeleid van `DB_PASSWORD`,
`REDIS_PASSWORD` en de interne servicenamen; de waarden uit `.env` worden daar overschreven.

### Productiestack lokaal proberen (E2E)

`bash tests/e2e/stack.sh up` bouwt en start de volledige productiestack als apart
Compose-project (`pricewatch-e2e`, eigen volumes, willekeurige wachtwoorden) op
`https://localhost` (Caddy-CA), met een testgebruiker en demodata. Daarna
`pnpm --filter @pricewatch/e2e-tests test` en `bash tests/e2e/stack.sh down`.

### Containers

| Container           | Poort (intern) | Publiek                 | Health                            |
| ------------------- | -------------- | ----------------------- | --------------------------------- |
| caddy               | 80, 443        | Ja                      | —                                 |
| web                 | 3000           | Via Caddy               | `/api/health`                     |
| api                 | 3001           | Nee                     | `/api/health/live`                |
| worker              | 3002           | Nee                     | `/health/live`                    |
| notification-worker | 3003           | Nee                     | `/health/live`                    |
| mcp                 | 3005           | Via Caddy `/mcp`        | `/health/live`                    |
| postgres            | 5432           | Nee                     | `pg_isready`                      |
| redis               | 6379           | Nee                     | `redis-cli ping` (met wachtwoord) |
| migrate             | —              | Nee (profiel `migrate`) | eenmalige job                     |

Hardening: multi-stage builds, `pnpm deploy --prod` (alleen runtime-dependencies), non-root
gebruiker `node`, read-only root-bestandssysteem, `init: true`, `no-new-privileges`,
`cap_drop: ALL`, pids- en resource-limits, logrotatie (json-file 10 MB × 5), gepinde images.
Netwerken: `backend` is intern (geen internet voor PostgreSQL, Redis, API, web en MCP);
`egress` alleen voor de workers en Caddy. Redis draait met wachtwoord, AOF + RDB en
`noeviction`. Caddy: HSTS, CSP `frame-ancestors`, `X-Frame-Options`, `Permissions-Policy`,
admin-API uit, body-limiet, geen `Server`-header, bezoekers-IP via `X-Real-IP`.

## Back-upstrategie

- Dagelijks `infrastructure/backups/backup.sh` (cron 02:15): versleutelde PostgreSQL-dump +
  checksum; 14 dagelijkse en 8 wekelijkse bewaren.
- Externe kopie van de (al versleutelde) bestanden met rclone/restic.
- Maandelijks `infrastructure/backups/restore-test.sh`; volledig herstel met `restore.sh`.
- Redis: AOF-persistentie; PostgreSQL blijft de bron van waarheid (de worker herstelt
  schedulers en meldingsjobs zelf na Redis-dataverlies).

## Budget (indicatief per maand)

| Kost             | Indicatie        |
| ---------------- | ---------------- |
| Europese VPS     | €20–35           |
| Externe back-ups | €3–5             |
| Zoek-API         | €5–30            |
| E-mail           | €0–5             |
| Web Push         | Gratis           |
| Domein           | €1–2             |
| Claude API       | Optioneel        |
| **Totaal**       | **circa €29–77** |
