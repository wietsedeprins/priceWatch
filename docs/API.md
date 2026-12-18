# Backend API

Fastify + TypeScript, intern bereikbaar op poort 3001 (nooit publiek: het dashboard en de
MCP-server roepen de API aan via het interne Docker-netwerk). Geïmplementeerd in Sprint 1.

## Conventies

- **Authenticatie:** `Authorization: Bearer <token>` op alle routes behalve health en login.
  - Sessietoken `pws_…` (dashboard, via `POST /api/auth/login`), geldig `SESSION_TTL_HOURS` (standaard 7 dagen).
  - API-sleutel `pwk_…` (MCP-server, integraties), met scopes en optionele vervaldatum.
  - In de database staat alleen een SHA-256-hash van elk token.
- **Scopes:** `read` voor GET, `write` voor mutaties, `admin` voor API-sleutelbeheer.
  Sessies hebben alle scopes. Een ontbrekende scope geeft `403 FORBIDDEN`.
- **Isolatie:** elke query filtert op de ingelogde gebruiker. Resources van een andere
  gebruiker geven `404` (bestaan wordt niet onthuld).
- **Validatie:** Zod op body, query en params; onbekende velden worden geweigerd (`400`).
- **Bedragen:** altijd strings met 2 decimalen (`"199.99"`), nooit floats. Invoer mag een
  string of JSON-getal zijn (max. 2 decimalen). `shippingCost: null` + `shippingKnown: false`
  betekent verzendkosten ONBEKEND (dan bevat `totalPrice` geen verzending).
- **Paginering:** `?page=1&pageSize=20` (max 100; historiek max 500). Antwoord:
  `{ data: [...], pagination: { page, pageSize, total, totalPages } }`.
- **Fouten:** `{ error: { code, message, details?, requestId } }`. Codes: `VALIDATION_ERROR` (400),
  `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), `CONFLICT` (409),
  `LIMIT_EXCEEDED` (422), `RATE_LIMITED` (429), `INTERNAL_ERROR` (500).
- **Rate limiting:** `RATE_LIMIT_MAX` requests/min per IP (standaard 300), login
  `RATE_LIMIT_LOGIN_MAX`/min (standaard 10). Redis-store, gedeeld tussen instanties; bij
  Redis-uitval wordt niet geblokkeerd (fail-open). Health is uitgezonderd.
- **Auditlog:** elke mutatie schrijft in dezelfde transactie een `audit_logs`-rij met actor
  (`session:<id>`, `api_key:<id>`, `system:cli`).

## Endpoints

| Methode | Pad                               | Scope | Doel                                                                                                                     |
| ------- | --------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------ |
| GET     | `/api/health`                     | —     | Status van API, database en Redis (503 bij degradatie)                                                                   |
| GET     | `/api/health/live`                | —     | Liveness                                                                                                                 |
| POST    | `/api/auth/login`                 | —     | `{ email, password }` → `{ token, expiresAt }`                                                                           |
| POST    | `/api/auth/logout`                | read  | Huidige sessie intrekken (204)                                                                                           |
| GET     | `/api/auth/me`                    | read  | Gebruiker + type authenticatie en scopes                                                                                 |
| GET     | `/api/api-keys`                   | admin | API-sleutels (zonder geheim)                                                                                             |
| POST    | `/api/api-keys`                   | admin | `{ name, scopes?, expiresInDays? }` → sleutel (eenmalig)                                                                 |
| DELETE  | `/api/api-keys/:id`               | admin | Sleutel intrekken (204)                                                                                                  |
| POST    | `/api/products`                   | write | Product toevoegen (zie hieronder) → 201                                                                                  |
| GET     | `/api/products`                   | read  | Lijst; filters `active`, `q`, `country`                                                                                  |
| GET     | `/api/products/:id`               | read  | Detail + `bestOffer`, `offerCount` en `priceStats` (zie hieronder)                                                       |
| PATCH   | `/api/products/:id`               | write | Productgegevens en/of volginstellingen wijzigen                                                                          |
| DELETE  | `/api/products/:id`               | write | Deactiveren (soft delete, idempotent); historiek blijft                                                                  |
| POST    | `/api/products/:id/threshold`     | write | Prijsregel instellen (upsert per type)                                                                                   |
| GET     | `/api/products/:id/history`       | read  | Prijswaarnemingen; filters `country`, `offerId`, `from`, `to`                                                            |
| GET     | `/api/products/:id/offers`        | read  | Aanbiedingen, goedkoopste eerst; `country`, `inStock`, `active`, `condition`                                             |
| POST    | `/api/products/:id/check`         | write | "Controleer nu": handmatige prijscontrole in de wachtrij → 202                                                           |
| POST    | `/api/checks`                     | write | Handmatige controle van alle actieve producten → 202                                                                     |
| GET     | `/api/products/:id/checks`        | read  | Controlelogboek (dagelijks en handmatig), nieuwste eerst                                                                 |
| GET     | `/api/alerts`                     | read  | Alerts; filters `status`, `productId`                                                                                    |
| GET     | `/api/alerts?active=true`         | read  | Alleen niet-afgehandelde alerts (`active=false`: afgehandeld)                                                            |
| POST    | `/api/alerts/:id/resolve`         | write | Alert afhandelen (idempotent, `alert_events` + audit)                                                                    |
| GET     | `/api/products/:id/price-series`  | read  | Grafiekdata: laagste geschikte totaalprijs per dag (tijdzone gebruiker) en land; `days` (1-365, standaard 90), `country` |
| GET     | `/api/reports/savings`            | read  | Besparingsrapport per actief product; `days` (standaard 30)                                                              |
| GET     | `/api/search-sources`             | read  | Zoekbronnen met eigen statistiek (`days`, standaard 7); nooit `config`                                                   |
| PATCH   | `/api/search-sources/:id`         | admin | `{ enabled }`; vereist ook de rol ADMIN (bronnen zijn gedeeld)                                                           |
| GET     | `/api/search-status`              | read  | Lopende controles, laatste controle, recente zoekopdrachten; `productId`, `limit`                                        |
| GET     | `/api/system/status`              | read  | Diensten, wachtrij, planning, eigen controles/meldingen (24 u), outbox-achterstand                                       |
| GET     | `/api/settings`                   | read  | Instellingen + `productLimit` en `activeProducts`                                                                        |
| PATCH   | `/api/settings`                   | write | `timezone`, `locale`, `currency` (EUR), `dailyCheckTime`, `name`, `dailyReport`                                          |
| GET     | `/api/notifications/channels`     | read  | Meldingskanalen (e-mail; Web Push met aantal toestellen)                                                                 |
| POST    | `/api/notifications/channels`     | write | `{ type: "EMAIL", destination }` → 201 (max 5, 409 bij duplicaat)                                                        |
| PATCH   | `/api/notifications/channels/:id` | write | `{ enabled?, destination? }`                                                                                             |
| DELETE  | `/api/notifications/channels/:id` | write | Kanaal verwijderen (Web Push: ook alle toestellen) → 204                                                                 |
| POST    | `/api/notifications/test`         | write | Testmelding naar alle actieve kanalen → 202 `{ queued }` (max 1/min)                                                     |
| GET     | `/api/notifications/logs`         | read  | Leveringslogboek; filters `kind`, `status`, `alertId`                                                                    |
| GET     | `/api/push/vapid-public-key`      | read  | `{ publicKey }` (503 als Web Push niet geconfigureerd is)                                                                |
| GET     | `/api/push/subscriptions`         | read  | Toestellen (zonder sleutels of volledig endpoint)                                                                        |
| POST    | `/api/push/subscriptions`         | write | `PushSubscription.toJSON()` registreren → 201/200 (max 20 toestellen)                                                    |
| DELETE  | `/api/push/subscriptions`         | write | `{ endpoint }` afmelden → 204 (404 voor andermans toestel)                                                               |

`:id` van een product is de id van het **gevolgde product** (per gebruiker); `productId` in de
response is het gedeelde catalogusproduct.

### Dashboard en MCP (Sprint 5)

- `GET /api/products/:id` bevat naast `bestOffer` (goedkoopste actieve aanbieding, ook met
  onbekende verzending) ook `bestVerifiedOffer`: de goedkoopste geverifieerde aanbieding met
  gekende verzending, op voorraad en in de juiste conditie (dezelfde basis als alerts).
- `price-series` telt enkel alert-geschikte waarnemingen (geverifieerd, gekende verzending) in de
  landen en conditie van het product.
- Besparingsrapport: per product `currentBestPrice`, `highestBestPrice` (hoogste beste prijs in de
  periode), `savings` = hoogste − huidige (nooit negatief), `savingsPercent`, `thresholdPrice`,
  `distanceToThreshold` (negatief = onder de doelprijs), `belowThreshold`; `totals` met exacte
  som. Alle bedragen zijn strings met 2 decimalen.
- Web-BFF: de browser gebruikt `/api/pw/<pad>` (Next.js), dat alleen een vaste lijst
  (methode, pad) doorlaat naar de API met het sessietoken uit de cookie; al het andere → 404.

### Meldingen (Sprint 4)

- Bij het aanmaken van een gebruiker wordt een e-mailkanaal met het accountadres aangemaakt.
- Push-endpoints moeten HTTPS zijn en bij een gekende pushdienst horen (FCM, Mozilla, Apple,
  Windows of `PUSH_ENDPOINT_HOSTS`), anders 400: zo kan de notification-worker niet misbruikt
  worden om willekeurige hosts aan te spreken (SSRF). Hetzelfde endpoint opnieuw registreren
  werkt de sleutels bij; een endpoint van een andere gebruiker wordt overgenomen (geaudit).
- De API leest de VAPID private key nooit; enkel de notification-worker gebruikt die.
- **CSRF:** een mutatie met een `Origin` die niet `APP_URL` (of `API_ALLOWED_ORIGINS`) is, of
  met `Sec-Fetch-Site: cross-site` zonder `Origin`, krijgt 403. Verzoeken zonder `Origin`
  (CLI, MCP, server-side) blijven toegelaten: zij gebruiken een Bearer-token, geen cookie.
- De browser praat niet rechtstreeks met de API: de Next.js-app (BFF) bewaart het sessietoken
  in een httpOnly-cookie `pw_session` (SameSite=Strict, Secure bij HTTPS) en stuurt door via
  `API_INTERNAL_URL`. BFF-routes: `POST/DELETE /api/session`, `GET /api/push/public-key`,
  `POST/DELETE /api/push/subscription`, `POST /api/notifications/test`; mutaties vereisen een
  `Origin` gelijk aan de app en JSON (403/415).

### Prijscontroles (Sprint 3)

`POST /api/products/:id/check` antwoordt `202 { productId, jobId, queued }`. Binnen dezelfde minuut
geeft een herhaald verzoek dezelfde `jobId` met `queued: false` (geen dubbele controle). Een
inactief product geeft 409, een product van een andere gebruiker 404, en zonder wachtrij (Redis)
503 `SERVICE_UNAVAILABLE`. De API voert zelf nooit controles uit: de worker doet dat.

`priceStats` in `GET /api/products/:id` (null zolang er geen controle was):
`bestTotalPrice`, `bestOfferId`, `previousBestPrice`, `changePercent` (met teken, bv. `"-8.33"`),
`lowestEver`, `lastCheckedAt`, `lastCheckStatus`, `lastCheckStartedAt`. Alleen alert-geschikte
prijzen (geverifieerd, gekende verzendkosten) tellen mee.

### Product toevoegen

```json
{
  "name": "Sony WH-1000XM6",
  "brand": "Sony",
  "model": "WH-1000XM6",
  "ean": "4006381333931",
  "mpn": "WH1000XM6/B",
  "condition": "NEW",
  "countries": ["BE", "NL", "DE", "FR"],
  "frequency": "DAILY",
  "thresholdPrice": 299.99
}
```

Alleen `name` is verplicht. `ean` wordt genormaliseerd en gevalideerd (GS1-controlecijfer).
Bestaat een catalogusproduct met dezelfde EAN/MPN, dan wordt het hergebruikt. Volgt de
gebruiker het al: `409` met `details.trackedProductId`. Boven de limiet: `422 LIMIT_EXCEEDED`.
`thresholdPrice` maakt een `BELOW_THRESHOLD`-regel aan.

### Productgegevens wijzigen

Catalogusvelden (`name`, `brand`, `model`, `description`, `category`, `imageUrl`, `condition`)
zijn gedeeld. Ze kunnen alleen gewijzigd worden zolang geen andere gebruiker het product volgt,
anders `409`. Volginstellingen (`active`, `countries`, `frequency`) zijn altijd per gebruiker.
Heractiveren (`active: true`) respecteert de productlimiet.

### Prijsregels

| `type`             | Vereist                    |
| ------------------ | -------------------------- |
| `BELOW_THRESHOLD`  | `thresholdPrice` (> 0)     |
| `EQUALS_THRESHOLD` | `thresholdPrice` (> 0)     |
| `PERCENTAGE_DROP`  | `percentage` (0 < p ≤ 100) |
| `NEW_LOWEST_PRICE` | —                          |
| `NEW_OFFER`        | —                          |

Optioneel `enabled` (standaard `true`). Verkorte vorm `{ "thresholdPrice": 100 }` betekent
`BELOW_THRESHOLD`. Eén regel per type: opnieuw instellen overschrijft.

## Beheer-CLI

```bash
# lokaal
echo 'sterk-wachtwoord' | pnpm --filter @pricewatch/api cli user:create --email jij@example.be --name Jij --admin
pnpm --filter @pricewatch/api cli apikey:create --email jij@example.be --name mcp --scopes read,write
pnpm --filter @pricewatch/api cli apikey:list --email jij@example.be
pnpm --filter @pricewatch/api cli apikey:revoke --email jij@example.be --id <uuid>
echo 'nieuw-wachtwoord' | pnpm --filter @pricewatch/api cli user:password --email jij@example.be

# productie (Docker)
docker compose run --rm -T api node dist/cli.js user:create --email jij@example.be --admin < wachtwoord.txt
```

Wachtwoorden: minstens 12 tekens, via stdin of `PRICEWATCH_PASSWORD` (nooit als argument,
zodat ze niet in de shell-history belanden). Een wachtwoordwijziging trekt alle sessies in.
