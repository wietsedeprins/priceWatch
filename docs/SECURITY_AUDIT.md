# Security audit (Sprint 6)

> Audit van PriceWatch OS vóór de eerste productie-release (18 december 2026), uitgevoerd op de
> code van `main` na Sprint 5 plus de Sprint 6-wijzigingen. Principes en ontwerp: [SECURITY.md](SECURITY.md).
> Pre-productiecontrole: [PRODUCTION_CHECKLIST.md](PRODUCTION_CHECKLIST.md).

## Samenvatting

| Gebied                | Oordeel     | Opmerking                                                                  |
| --------------------- | ----------- | -------------------------------------------------------------------------- |
| Authenticatie         | Goed        | scrypt, gehashte tokens, constante timing, sessie-intrekking               |
| Autorisatie en scopes | Goed        | scope per route, ADMIN-rol voor gedeelde configuratie                      |
| Gebruikersisolatie    | Goed        | `userId` op elke query, 404 voor vreemde ids, integratietests per endpoint |
| API                   | Goed na fix | per-bezoeker rate limit hersteld (S6-01), 503 bij DB-uitval                |
| MCP                   | Goed        | eigen sleutel per client, Host/Origin/HTTPS, rate limit, geen shell        |
| Database              | Goed        | intern netwerk, geen publieke poort, transacties, CHECK-constraints        |
| Redis                 | Goed na fix | wachtwoord, persistentie en noeviction toegevoegd (S6-03)                  |
| Docker                | Goed na fix | capabilities weg, interne netwerken, gepinde images (S6-04/05)             |
| Geheimen              | Goed        | alleen `.env` (600), preflight, nooit gelogd of in images                  |
| Logging en retentie   | Goed na fix | retentiebeleid toegevoegd (S6-08)                                          |
| Back-ups              | Goed na fix | versleuteld, gecontroleerd, hersteltest (S6-09)                            |
| Afhankelijkheden      | Goed na fix | `pnpm audit`: 0 kwetsbaarheden na override (S6-10)                         |

Geen openstaande kritieke of hoge bevindingen. Resterende risico's staan onderaan.

## Methode

- Handmatige review van authenticatie, autorisatie, BFF/CSRF, MCP-transport, Compose, Caddy,
  Dockerfiles, foutafhandeling, logging en scripts.
- Aanvalsscenario's als geautomatiseerde tests: integratietests (`tests/integration/*`),
  E2E tegen de productiestack (`tests/e2e/security.spec.ts`: headers, HTTP→HTTPS, API niet
  publiek, CSRF, MCP zonder/met ongeldige sleutel/vreemde Origin).
- `pnpm audit` (productie- en ontwikkelafhankelijkheden).
- Preflight-controle van `.env` (`infrastructure/scripts/preflight.sh`, getest in
  `infrastructure/scripts/preflight.test.ts`).

## Bevindingen en oplossingen

### S6-01 Login-rate-limit gold voor alle bezoekers samen (hoog, opgelost)

De browser praat met de web-container (BFF), die de API aanroept. De API zag dus voor elke
bezoeker het IP-adres van de web-container: de limiet van 10 loginpogingen per minuut gold voor
iedereen samen. Een aanvaller kon zo de eigenaar buitensluiten (DoS op de login), en de
brute-force-bescherming hing niet aan het adres van de aanvaller.
**Oplossing:** Caddy zet `X-Real-IP {remote_host}` (overschrijft clientwaarden), de web-app geeft
dat (enkel een geldig IP) door als `X-Forwarded-For`, en de API vertrouwt die header alleen van
loopback/private netwerken (`API_TRUST_PROXY`). Tests: `apps/api/src/app.test.ts`,
`apps/web/src/lib/client-ip.test.ts`, `tests/integration/ratelimit.test.ts`.

### S6-02 `trustProxy: true` liet elke peer zijn adres vervalsen (middel, opgelost)

Met `trustProxy: true` nam Fastify `X-Forwarded-For` van iedereen aan. Zolang de API niet
publiek is, was dit niet uitbuitbaar, maar een configuratiefout zou de rate limit omzeilbaar
maken. **Oplossing:** zie S6-01; een publieke peer kan `X-Forwarded-For` niet meer gebruiken (getest).

### S6-03 Redis zonder wachtwoord, zonder eviction-beleid (middel, opgelost)

Elke container op het netwerk kon Redis (wachtrijen, rate-limit-tellers, product-locks)
lezen en wijzigen, en bij geheugendruk kon Redis BullMQ-sleutels verwijderen.
**Oplossing:** `requirepass` (via `REDIS_PASSWORD`, nooit in Git), `maxmemory 400mb` met
`noeviction`, AOF (`everysec`) en RDB-snapshots; healthcheck met `REDISCLI_AUTH`.

### S6-04 Containers met standaard-capabilities en internettoegang (middel, opgelost)

**Oplossing:** `cap_drop: [ALL]`, `no-new-privileges`, `pids`-limiet en read-only root-FS voor
alle app-containers. Twee netwerken: `backend` is `internal` (PostgreSQL, Redis, API, web, MCP
hebben geen internettoegang), `egress` alleen voor de workers (webshops, SMTP, pushdiensten) en
Caddy (ACME). Alleen Caddy publiceert poorten.

### S6-05 Niet-gepinde images (laag, opgelost)

`postgres:17-alpine`, `redis:7-alpine`, `caddy:2-alpine` en `node:22-alpine` konden bij elke
build een andere versie opleveren. **Oplossing:** vastgepind op `postgres:17.12-alpine`,
`redis:7.4.12-alpine`, `caddy:2.11.9-alpine`, `node:22.24.0-alpine` (ook in CI). Updates zijn
een bewuste wijziging (zie [OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md#onderhoud)).

### S6-06 Ontbrekende headers en open Caddy-admin-API (laag, opgelost)

**Oplossing:** `admin off`, `X-Frame-Options DENY`, `Content-Security-Policy` met
`frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'` (alleen als de
app geen eigen CSP zet: de service worker heeft een strengere), `Permissions-Policy`,
`Cross-Origin-Opener-Policy`, body-limiet 1 MB, `-X-Powered-By`. E2E-test controleert de headers.

### S6-07 Productie met `http://`-APP_URL (laag, opgelost)

Met een `http://`-APP_URL krijgt de sessiecookie geen `Secure`-vlag. **Oplossing:** de API
weigert te starten in productie zonder `https://` en de preflight controleert het ook.

### S6-08 Geen dataretentie (middel, opgelost)

Sessies, auditlog, leveringslogs, zoekruns en outbox-events groeiden onbeperkt (privacy en
opslag). **Oplossing:** nachtelijke retentiejob met instelbare termijnen; alleen gegevens in een
eindtoestand; prijshistoriek standaard bewaard. Zie [OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md#dataretentie).

### S6-09 Geen back-up en herstel (hoog voor beschikbaarheid, opgelost)

**Oplossing:** `backup.sh` (AES-256 met PBKDF2, passphrase alleen uit een bestand, checksum,
controle vóór bewaren, 14 dagelijkse + 8 wekelijkse), `restore.sh` (één transactie, bevestiging,
migraties) en `restore-test.sh` (maandelijks, raakt live niet aan). Getest in CI tegen de
productiestack.

### S6-10 Kwetsbare transitieve ontwikkelafhankelijkheid (laag, opgelost)

`pnpm audit` meldde `effect` ≤ 3.22.0 (ReDoS, GHSA-7589-6fvf-x4pw) via de Prisma-CLI. Alleen
gebruikt met de eigen, vertrouwde `prisma.config.ts` (niet bereikbaar met externe invoer), maar
toch opgelost met een pnpm-override naar 3.22.6. Runtime-images bevatten de CLI niet (behalve de
eenmalige migratiejob).

### S6-11 Database-uitval gaf een generieke 500 (informatief, opgelost)

Er lekten geen gegevens, maar clients konden een tijdelijke storing niet herkennen.
**Oplossing:** Prisma-verbindingsfouten (P1001/P1002/P1008/P1017/P2024) worden `503
SERVICE_UNAVAILABLE` met een generieke tekst, nooit host, poort of verbindingsgegevens (getest).

### S6-12 Verloren Redis-data kon meldingen en planning stil laten wegvallen (middel, opgelost)

Na verlies van de Redis-volume bleven de schedulers weg tot de worker herstartte, en outbox-events
die al naar de wachtrij waren doorgezet (maar nog niet geleverd) werden nooit verstuurd.
**Oplossing:** de worker controleert de onderhoudsschedulers elke 5 minuten, en
`reconcile-outbox` plaatst verloren meldingsjobs opnieuw (idempotent per `deliveryKey`). Getest
in `tests/integration/resilience.test.ts`.

## Gecontroleerd zonder bevindingen

- **Wachtwoorden en tokens:** scrypt (N=2^17), 256-bit tokens, alleen SHA-256-hashes in de
  database, API-sleutel eenmalig getoond, sessie-intrekking bij wachtwoordwijziging.
- **CSRF:** cookie `httpOnly`, `Secure`, `SameSite=Strict`; BFF-mutaties vereisen de eigen
  Origin en JSON; de API weigert vreemde Origins; de BFF is een allowlist (geen open relay).
- **Isolatie:** `findOwned`-patroon; integratietests voor elk endpoint, ook via MCP.
- **MCP:** geen gedeelde serversleutel in HTTP-modus, sleutel per client gevalideerd via de API
  (60 s cache, intrekking werkt binnen een minuut), geen shell-, bestands- of databasetools.
- **SSRF:** discovery via `PoliteFetcher` (DNS-controle op private adressen, per redirect),
  push-endpoints via allowlist.
- **Invoer:** Zod op alle API-, MCP-, job- en providerinvoer; ongeldige retailer-responses
  leveren nooit een verzonnen prijs of verzending op (getest).
- **Logging:** pino-redactie van geheimen; geen request-headers in API-logs; Caddy redigeert
  `Authorization`/`Cookie`; foutmeldingen naar gebruikers zonder stacktraces.
- **Geheimen:** `.env` en sleutels in `.gitignore` en `.dockerignore`; geen geheimen in images;
  VAPID private key en SMTP-gegevens alleen in de notification-worker.

## Resterende risico's (geaccepteerd of later)

| Risico                                                               | Beoordeling | Maatregel / plan                                                      |
| -------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------- |
| Geen `script-src`-CSP voor de Next.js-pagina's (inline scripts)      | Laag        | Geen gebruikersinhoud als HTML; React escapet. Later: CSP met nonces. |
| Login-rate-limit faalt open als Redis down is                        | Laag        | Bewuste keuze voor beschikbaarheid; scrypt maakt raden duur.          |
| Redis-wachtwoord zichtbaar in `docker inspect`/`ps` op de host       | Laag        | Alleen root/docker-groep op de host; die heeft sowieso alle toegang.  |
| Eén gebruiker; meerdere klanten vereisen tenant-gebonden constraints | Open        | Vóór commerciële multi-tenant-release (zie checklist).                |
| Webshopvoorwaarden, privacy (GDPR) en gebruiksvoorwaarden            | Open        | Juridische controle, geen technische maatregel.                       |
| Back-up-passphrase verloren = back-ups onbruikbaar                   | Middel      | Passphrase in een wachtwoordmanager buiten de server bewaren.         |
| Geen externe uptime-monitoring standaard                             | Laag        | `MONITOR_PING_URL` instellen (zie installatie).                       |
