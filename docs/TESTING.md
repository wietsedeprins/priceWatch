# Testing

> Afgeleid uit spec §8 en §11. Testframework en CI-workflow worden in Sprint 0 opgezet.

## Strategie

- **Unit**: per package (matching, prijsberekening, dedupeKey, landprofielen, Zod-schema's).
  Nooit afhankelijk van betaalde API's → mock provider voor discovery.
- **Integratie** (`tests/integration/`): API + PostgreSQL + Redis (Docker), migraties,
  gebruikersisolatie, outbox, BullMQ-jobs, notificaties met mock SMTP / gemockte push.
- **E2E** (`tests/e2e/`): Playwright tegen de volledige productiestack (Caddy HTTPS, web, API,
  workers, MCP over HTTP, PostgreSQL, Redis), desktop en mobiel.
- Tests draaien vóór elke commit; nooit beweren dat tests slagen zonder ze uit te voeren.

## Verplichte scenario's per sprint

- Sprint 1: CRUD, permissies, integriteit, productlimiet (25).
- Sprint 2: alle landen, verkeerde varianten, fouten en time-outs, onbekende verzending.
  Geïmplementeerd in `packages/discovery/tests/` (unit, nep-web via geïnjecteerde `fetch`,
  geen betaalde API's) en `tests/integration/discovery.test.ts` (opslag, idempotentie,
  CHECK-constraints, Redis-rate-limit). `tests/integration/playwright-renderer.test.ts` draait
  echte Chromium wanneer Playwright geïnstalleerd is (anders overgeslagen).
- Sprint 3: drempel wel/niet gekruist, onbekende verzending, prijsstijging, nieuw laagterecord,
  worker-herstart, dubbele uitvoering, zomer-/wintertijd (DST).
  Geïmplementeerd in `packages/price-engine/tests/` (regels, exacte percentages, dedupeKey),
  `apps/worker/src/processor.test.ts` (jobtypes, lock-overname na herstart, DST via BullMQ
  `getNextMillis`: 07:00 Brussel = 05:00 UTC zomer / 06:00 UTC winter, ook op de omschakeldagen)
  en `tests/integration/price-engine.test.ts` (echte PostgreSQL/Redis/BullMQ: alerts + outbox in
  één transactie, onbekende verzending, prijsstijging, nieuw laagterecord, nieuwe aanbieding,
  gelijktijdige en herhaalde uitvoering, crash na opslag, BullMQ-retry, scheduler-sync,
  dagelijkse fan-out, outbox-relay, API "Controleer nu").
- Sprint 4: mock SMTP, gemockte push, retries zonder duplicaten, ongeldige subscriptions.
  Geïmplementeerd in `packages/notifications/tests/` (sjablonen, escaping, minimale payloads,
  SMTP-/pushfoutclassificatie, endpoint-allowlist), `apps/notification-worker/src/processor.test.ts`,
  `apps/web` (CSRF-helper; `public/sw.js` geëvalueerd met een nep-`self`: payload, klik,
  geen externe URL's) en `tests/integration/notifications.test.ts` (echte PostgreSQL/Redis/BullMQ,
  mock-SMTP-server via `smtp-server` + `mailparser`, `MemoryPushSender`: levering per kanaal en
  toestel, herhaalde en gelijktijdige levering zonder duplicaten, retry en laatste poging,
  410-opruiming, permanente 550, verlopen claim, uitgeschakelde kanalen, ontbrekende configuratie,
  dagrapport, systeemfout, API: kanalen, toestellen, SSRF, eigenaarschap, CSRF, testmelding,
  logboek, end-to-end via BullMQ).
- Sprint 5: elke MCP-tool, ongeautoriseerde requests, CRUD, grafieken, HTTP-transport.
  Geïmplementeerd in `mcp/pricewatch-mcp/src/server.test.ts` (alle 16 tools: pad, methode, body,
  validatie vóór de API, foutvertaling 401/403/404, mutatielog, resources, prompts, geen
  shell-tool), `mcp/pricewatch-mcp/src/http.test.ts` (Streamable HTTP met de SDK-client:
  authenticatie, sessietoken/ingetrokken sleutel → 401, Host/Origin → 403, HTTPS, rate limit
  → 429, JSON/body-limiet, gebruikersisolatie), `apps/web/src/lib/dashboard.test.ts`
  (grafiekdata, euro-opmaak, BFF-allowlist) en `tests/integration/dashboard-mcp.test.ts`
  (echte API en PostgreSQL: grafiekreeks per Brusselse dag en land, besparingsrapport,
  zoekbronnen/zoekstatus, systeemstatus, alerts afhandelen, isolatie; MCP-CRUD tegen de echte
  API, read-only sleutel, productlimiet, meldingen; HTTP-transport met echte API-sleutels).
- Sprint 6: worker-herstart, queue-herstel, notificatieretries, outbox-herstel, provider-uitval,
  database-uitval, ongeldige retailer-responses, productie-Docker-build, back-up + restore.
  Geïmplementeerd in `tests/integration/resilience.test.ts` (echte PostgreSQL/Redis/BullMQ:
  gecrashte worker → stalled job overgenomen en één keer afgerond; Redis onbereikbaar → outbox
  blijft staan en wordt later doorgezet; verloren meldingsjobs opnieuw (eenmalig); schedulers
  terug na Redis-dataverlies; SMTP down → retry, daarna precies één mail; database down → 503
  zonder verbindingsgegevens en een retrybare job die daarna slaagt; zoek-API down → PARTIAL met
  bekende pagina's; negatieve prijs, kapotte JSON-LD, binaire inhoud, HTTP 500, USD, te groot,
  CAPTCHA en ontbrekende prijs → niets verzonnen; dataretentie),
  `tests/integration/ratelimit.test.ts` (login-limiet per bezoeker achter de web-container,
  geen spoofing), `apps/worker/src/maintenance/maintenance.test.ts`,
  `infrastructure/scripts/preflight.test.ts`, `apps/api/src/env.test.ts` en de E2E-suite
  `tests/e2e/` (aanmelden/afmelden en sessie-intrekking, cookievlaggen, beste geverifieerde
  aanbieding, grafiek, prijsregel, handmatige controle, product toevoegen, alert afhandelen,
  alle pagina's zonder consolefouten, 404, HTTP→HTTPS, securityheaders, API niet publiek, CSRF,
  MCP via Caddy met/zonder sleutel en vreemde Origin). Back-up + hersteltest draaien in CI tegen
  dezelfde stack (`backup.sh` versleuteld, `restore-test.sh`).

## Commando's

```bash
pnpm test                                  # unit (geen infrastructuur nodig)
pnpm docker:dev:up && pnpm test:integration
bash tests/e2e/stack.sh up                 # productiestack (pricewatch-e2e) op https://localhost
pnpm --filter @pricewatch/e2e-tests test   # Playwright (eenmalig: pnpm --filter @pricewatch/e2e-tests exec playwright install chromium)
bash tests/e2e/stack.sh down               # stack en volumes verwijderen
```

## Acceptatietests

| #   | Test                                       |
| --- | ------------------------------------------ |
| 01  | Product toevoegen via dashboard            |
| 02  | Product toevoegen via MCP                  |
| 03  | Limiet van 25 producten afdwingen          |
| 04  | EAN-product correct herkennen              |
| 05  | Zoeken in BE, NL, DE en FR                 |
| 06  | Verkeerde productvarianten afwijzen        |
| 07  | Verzendkosten correct verwerken            |
| 08  | Dagelijkse controle om 07:00 uitvoeren     |
| 09  | Zomer- en wintertijd correct verwerken     |
| 10  | Prijshistoriek opslaan                     |
| 11  | Prijs onder drempel herkennen              |
| 12  | E-mailnotificatie ontvangen                |
| 13  | Pushnotificatie ontvangen                  |
| 14  | Dubbele notificaties voorkomen             |
| 15  | Prijscontrole herstellen na serverherstart |
| 16  | Databaseback-up herstellen                 |
| 17  | MCP-toegang beveiligen                     |
| 18  | Gebruikersgegevens isoleren                |

**Release go/no-go:** alle kritieke tests moeten slagen. Geen productie-release als prijsdata,
productmatching, tenant-isolatie, notificatie-idempotentie of back-upherstel niet aantoonbaar werken.
