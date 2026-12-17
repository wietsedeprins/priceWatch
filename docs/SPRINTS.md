# Sprintplanning en prompts

> Letterlijk overgenomen uit spec §8. Geef Claude Code telkens de prompt van de volgende sprint.

| Sprint                  | Resultaat                                                                  |
| ----------------------- | -------------------------------------------------------------------------- |
| 0 – Foundation          | Monorepo, Docker, PostgreSQL, Redis, TypeScript, Prisma, basisdocumentatie |
| 1 – Backend & Database  | Datamodel, authenticatie, productbeheer, API en prijsregels                |
| 2 – Discovery Engine    | Zoekproviders, BE/NL/DE/FR, productmatching en prijsverwerking             |
| 3 – Price Engine        | Scheduler, prijshistoriek, drempelcontrole en alerts                       |
| 4 – Notifications & PWA | SMTP, Web Push, service worker en notificatiebeheer                        |
| 5 – Dashboard & MCP     | Dashboard, grafieken, productbeheer en 16 MCP-tools                        |
| 6 – Production          | Security, back-ups, monitoring, VPS en end-to-endtests                     |

**Aanbevolen volgorde:** lokaal eerst Sprint 0 en 1 → discovery testen met mockprovider, daarna
één echte zoekprovider → prijscontrole valideren met vijf echte producten uit verschillende
categorieën → e-mail en push op eigen toestellen testen → uitbreiden naar 25 producten en alle
vier landen → pas daarna productie op VPS met HTTPS, back-ups en monitoring.

---

## Sprint 0 – Foundation

```
PRICEWATCH OS - SPRINT 0

Act as senior software architect and lead developer.
First inspect repository and Git status, identify user changes,
and create a feature branch. Do not overwrite existing work.

Build:
1. pnpm monorepo and strict TypeScript configuration.
2. Next.js web app and Fastify API.
3. Worker and notification-worker applications.
4. Shared packages and Prisma database package.
5. PostgreSQL and Redis configuration.
6. Docker Compose development environment.
7. Production Docker structure and MCP placeholder.
8. Zod environment validation and structured logging.
9. Central error handling and health endpoints.
10. Unit testing framework and CI workflow.

Create README.md, CLAUDE.md, .env.example, .gitignore,
ARCHITECTURE.md and DEPLOYMENT.md.

Test dependency installation, TypeScript, lint, Docker build,
database and Redis connectivity, and health endpoints.
Do not claim tests passed without running them.
Commit successful Sprint 0. Do not push. Report results.
```

## Sprint 1 – Backend & Database

```
PRICEWATCH OS - SPRINT 1

Implement the database models in DATABASE.md:
users, user_settings, products, product_identifiers,
tracked_products, price_rules, retailers, retailer_domains,
product_offers, price_observations, search_sources, search_runs,
search_results, alerts, alert_events, notification_channels,
push_subscriptions, notification_logs, audit_logs,
system_settings and outbox_events.

Add constraints, indexes, UUID keys, foreign keys, Decimal prices,
migrations and migration tests. Enforce user isolation.

Implement API:
POST/GET /api/products
GET/PATCH/DELETE /api/products/:id
POST /api/products/:id/threshold
GET /api/products/:id/history
GET /api/products/:id/offers
GET /api/alerts
GET/PATCH /api/settings
GET /api/health

Add authentication, authorization, Zod validation, pagination,
filtering, audit logs and rate limiting. Enforce 25 active products
server-side. Test CRUD, permissions, integrity and product limit.
Commit only when tests pass. Do not push.
```

## Sprint 2 – Discovery Engine

```
PRICEWATCH OS - SPRINT 2

Build automated discovery for BE, NL, DE and FR.
Support Dutch, French and German query generation.

Implement:
provider abstraction; query builder; country profiles;
EAN/GTIN and model matching; variant detection; retailer identity;
JSON-LD, product-feed, Search API and Playwright adapters;
price/shipping extraction; stock detection; confidence scoring;
source provenance; deduplication and domain rate limits.

Create a mock provider for tests; unit tests must not require paid APIs.
Respect site terms, robots policy and access restrictions.
No CAPTCHA or authentication bypass. Never invent product data.
Unknown shipping must be UNKNOWN. Only verified offers may alert.
Test all countries, wrong variants, failures and timeouts.
Commit successful Sprint 2; do not push.
```

## Sprint 3 – Price Engine

```
PRICEWATCH OS - SPRINT 3

Use BullMQ Job Schedulers. Default timezone Europe/Brussels,
daily execution at 07:00. Handle daylight saving time.

Implement daily and manual jobs, task generation, deduplication,
retry/backoff, locking, worker recovery and logs.

Implement total purchase price, shipping, VAT, currency and stock
validation; historical low; percentage changes; threshold comparisons.

Alert rules:
BELOW_THRESHOLD, EQUALS_THRESHOLD, PERCENTAGE_DROP,
NEW_LOWEST_PRICE, NEW_OFFER.

Use transactional outbox and prevent duplicate alerts across retries.
Test threshold crossed/not crossed, unknown shipping, price increase,
new low, worker restart, duplicate execution and DST.
Commit successful Sprint 3.
```

## Sprint 4 – Notifications & PWA

```
PRICEWATCH OS - SPRINT 4

Implement configurable SMTP notifications and responsive HTML/text
templates: price alert, daily report, system error and test notification.

Implement PWA manifest, service worker, push subscription management,
VAPID, push sender, subscription cleanup and notification click handling.

Use NotificationChannel, PushSubscription and NotificationLog.
Never expose VAPID private key. Protect endpoints, validate ownership,
protect against CSRF, remove invalid subscriptions, keep payloads minimal.
Retry failures safely, prevent duplicates and log delivery status.
Test with mock SMTP and mocked push services.
Commit successful Sprint 4.
```

Referentie service worker (`apps/web/public/sw.js`):

```js
self.addEventListener("push", (event) => {
  const payload = event.data?.json() ?? {};
  event.waitUntil(
    self.registration.showNotification(payload.title || "PriceWatch", {
      body: payload.body || "Nieuwe prijsalert",
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
      tag: payload.alertId || "pricewatch-alert",
      data: { url: payload.url || "/alerts" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    clients.openWindow(new URL(event.notification.data.url, self.location.origin).href),
  );
});
```

Alertinhoud: productnaam en model; webshop en land; productprijs, verzendkosten en totale prijs;
doelprijs en verschil; datum/tijd, voorraadstatus en rechtstreekse productlink.
E-mailtemplates met HTML en tekstalternatief; elke verzending loggen.

## Sprint 5 – Dashboard & MCP

```
PRICEWATCH OS - SPRINT 5

Build responsive Dutch Next.js dashboard:
overview, products, add/edit product, product detail, price history,
retailer offers, alerts, notifications, search sources, settings,
system health. Include charts, country filters, threshold controls,
push activation, manual checks and 25-product limit.

Build pricewatch-mcp using official MCP TypeScript SDK.
Implement all 16 tools listed in MCP.md, resources and prompts.
Support STDIO locally and Streamable HTTP remotely.
MCP must use authenticated backend API only, never database directly.
Add validation, user isolation, rate limits, audit logs and no shell tool.
Test every tool, unauthorized requests, CRUD, charts and HTTP transport.
Commit successful Sprint 5; do not push.
```

## Sprint 6 – Production

```
PRICEWATCH OS - SPRINT 6

Perform production hardening: authentication, authorization,
multi-user isolation, database/MCP/API/Docker security, secrets,
rate limits, logging and retention.

Prepare production Compose, Caddy HTTPS, health checks, resource limits,
non-root containers, migrations as a deployment step, backups, restore,
Redis persistence and log rotation.

Test worker restart, queue recovery, notification retries, outbox recovery,
provider outage, database outage and invalid retailer responses.
Run all unit, integration and E2E tests; production Docker build;
backup and restore test.

Create FINAL_INSTALLATION.md, PRODUCTION_CHECKLIST.md,
SECURITY_AUDIT.md and OPERATIONS_MANUAL.md.
Do not deploy or push without explicit approval. Report release status.
```

## Officiële documentatie

- MCP TypeScript SDK: https://github.com/modelcontextprotocol/typescript-sdk
- BullMQ Job Schedulers: https://docs.bullmq.io/guide/job-schedulers
- Web Push API: https://developer.mozilla.org/en-US/docs/Web/API/Push_API
- Prisma: https://www.prisma.io/docs
- Docker Engine op Ubuntu: https://docs.docker.com/engine/install/ubuntu/
