# Databaseontwerp

> Afgeleid uit spec §4, geïmplementeerd in Sprint 1. Bron van waarheid:
> `packages/database/prisma/schema.prisma` en de migraties in `packages/database/prisma/migrations/`.
> Het referentieschema uit de spec staat in `docs/spec/` (PDF, p. 7–10).

De database is multi-user-ready, ook al start PriceWatch met één account. Persoonlijke
gegevens worden aan `user_id` gekoppeld.

## Tabellen

| Groep            | Tabellen                                                     |
| ---------------- | ------------------------------------------------------------ |
| Gebruikers       | users, user_settings, sessions, api_keys                     |
| Productcatalogus | products, product_identifiers                                |
| Monitoring       | tracked_products, price_rules                                |
| Webshops         | retailers, retailer_domains                                  |
| Aanbiedingen     | product_offers, price_observations                           |
| Discovery        | search_sources, search_runs, search_results                  |
| Alerts           | alerts, alert_events                                         |
| Notificaties     | notification_channels, push_subscriptions, notification_logs |
| Systeem          | audit_logs, system_settings, outbox_events                   |

## Relatiemodel

```
USERS 1---1 USER_SETTINGS
USERS 1---N TRACKED_PRODUCTS
PRODUCTS 1---N PRODUCT_IDENTIFIERS
PRODUCTS 1---N TRACKED_PRODUCTS
TRACKED_PRODUCTS 1---N PRICE_RULES
PRODUCTS 1---N PRODUCT_OFFERS
RETAILERS 1---N PRODUCT_OFFERS
PRODUCT_OFFERS 1---N PRICE_OBSERVATIONS
TRACKED_PRODUCTS 1---N SEARCH_RUNS
SEARCH_RUNS 1---N SEARCH_RESULTS
TRACKED_PRODUCTS 1---N ALERTS
ALERTS 1---N ALERT_EVENTS
USERS 1---N NOTIFICATION_CHANNELS
USERS 1---N PUSH_SUBSCRIPTIONS
ALERTS 1---N NOTIFICATION_LOGS
USERS 1---N AUDIT_LOGS
USERS 1---N SESSIONS
USERS 1---N API_KEYS
```

## Aanvullende implementatieregels

- Deterministische `dedupeKey` op basis van gebruiker, product, aanbieding, regeltype en prijsniveau.
- Alerts en outbox-events transactioneel aanmaken.
- Unieke constraints voor notificatieleveringen om dubbele verzending te voorkomen.
- Push-subscriptions en gevoelige endpoints beveiligen; API-sleutels als secrets beheren.
- Limiet van 25 actieve producten server-side afdwingen (ook via API en MCP).
- Tenant-gebonden unieke constraints toevoegen waar nodig. Het `@@unique([type, value])`
  op `ProductIdentifier` is globaal en moet bij commerciële multi-tenant inzet herzien worden.

## Implementatie (Sprint 1)

### Afwijkingen t.o.v. het referentieschema

| Onderwerp                 | Keuze                                                                                                                  | Waarom                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Prisma                    | **7.10.1** gepind; generator `prisma-client`, URL in `prisma.config.ts`, driver adapter `@prisma/adapter-pg`           | Eén consistente, actuele versie (spec §11)                         |
| Tijdstempels              | `timestamptz(3)`                                                                                                       | Tijdzones (Europe/Brussels, zomer-/wintertijd) ondubbelzinnig      |
| Kolomnamen                | camelCase (Prisma-standaard); tabellen snake_case via `@@map`                                                          | Consistent met de tabellenlijst                                    |
| `users.role`              | enum `UserRole` (`USER`, `ADMIN`)                                                                                      | Geen vrije tekst                                                   |
| Landen                    | enum `Country` (`BE`, `NL`, `DE`, `FR`) voor `tracked_products.countries`, offers, retailers, search runs, identifiers | Typeveiligheid                                                     |
| Identifiers               | enum `IdentifierType` (`EAN`, `GTIN`, `MPN`, `UPC`)                                                                    | Geen vrije tekst                                                   |
| `price_rules`             | uniek `(trackedProductId, type)`                                                                                       | "Drempel instellen" is een upsert per type                         |
| `notification_logs`       | uniek `(alertId, channelId)` + `attempts`                                                                              | Eén levering per alert per kanaal: retries sturen nooit dubbel     |
| `notification_channels`   | uniek `(userId, type, destination)`                                                                                    | Geen dubbele kanalen                                               |
| `price_observations`      | extra `sourceUrl`, `extractionMethod`                                                                                  | Herkomst bewaren (spec §3 prijsregels)                             |
| `outbox_events`           | extra `lastError`                                                                                                      | Diagnose van mislukte verwerking                                   |
| `search_sources.name`     | uniek                                                                                                                  | Providers op naam configureren                                     |
| `user_settings.updatedAt` | toegevoegd                                                                                                             | Wijzigingen traceerbaar                                            |
| `sessions`, `api_keys`    | nieuwe tabellen                                                                                                        | Authenticatie (dashboard) en scoped, roteerbare API-sleutels (MCP) |
| FK-gedrag                 | alerts/notification logs cascaden met hun ouder; `alerts.offerId` en `search_runs.sourceId` → `SET NULL`               | Gebruiker verwijderen ruimt persoonlijke data op; catalogus blijft |

### Constraints in de migratie (niet uitdrukbaar in Prisma)

- Bedragen ≥ 0 (`product_offers`, `price_observations`, `alerts`); `matchScore` 0–100; valuta `^[A-Z]{3}$`.
- `price_rules`: drempel > 0, percentage 0–100, en de waarde moet bij het type passen
  (`BELOW/EQUALS_THRESHOLD` → `thresholdPrice`, `PERCENTAGE_DROP` → `percentage`, overige → geen waarde).
- `user_settings`: `productLimit` 1–1000, `dailyCheckTime` `HH:MM`.
- `tracked_products.countries` minstens één land.
- **Trigger `tracked_products_active_limit`**: weigert een nieuw of geheractiveerd actief
  gevolgd product boven `user_settings.productLimit` (standaard 25). Een advisory lock per
  gebruiker serialiseert gelijktijdige inserts. De API controleert eerst zelf (nette `422`) met
  dezelfde lock; de trigger is de garantie voor elke andere schrijver.

### Catalogus en multi-tenancy

`products` en `product_identifiers` vormen een **gedeelde catalogus**: dezelfde EAN wordt door
meerdere gebruikers hergebruikt; persoonlijke data hangt aan `tracked_products.userId`.
Catalogusvelden zijn alleen wijzigbaar zolang één gebruiker het product volgt.
`@@unique([type, value])` op identifiers is globaal: herzien vóór commerciële multi-tenant inzet
(bv. per tenant scheiden of catalogusbeheer centraliseren).

### Discovery (Sprint 2)

| Wijziging                                                                                        | Waarom                                                                           |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `product_offers.title`, `gtin`, `extractionMethod`                                               | Wat de bron zei en hoe het gelezen is (JSON-LD, feed, browser)                   |
| `extraCosts` op `product_offers` en `price_observations` (standaard 0)                           | Totaalprijs = product + verzending + verplichte bijkomende kosten                |
| CHECK `*_total_consistent`: `totalPrice = productPrice + COALESCE(shippingCost, 0) + extraCosts` | Een totaal kan nooit "stil" verzendkosten bevatten of missen                     |
| `search_runs.runKey` (uniek)                                                                     | Idempotentie: `<job>:<land>:<provider>`; een herhaalde job slaat niets dubbel op |
| `price_observations.searchRunId` + uniek `(offerId, searchRunId)`                                | Eén waarneming per aanbieding per zoekrun; herkomst naar de run                  |

Semantiek: `shippingCost = NULL` betekent **onbekende** verzendkosten naar België; `totalPrice`
bevat dan enkel het gekende deel en de aanbieding mag geen bevestigde drempel-alert geven.
`verifiedAt` is gezet wanneer de laatste controle de identiteit bevestigde (score ≥ 85 en geen
conflicten); anders `NULL`. `search_results.extractedData` bewaart de volledige herkomst:
provider, extractiemethode, bron-URL, tijdstip, land, prijs, verzending, voorraad, identifiers,
match-basis en notities. Retailers zijn uniek per geregistreerd domein (`retailer_domains.domain`).
Verzendvoorwaarden naar België per retailer staan in `system_settings["discovery.shippingProfiles"]`,
productfeeds in `search_sources` (type `PRODUCT_FEED`, `config` gevalideerd met Zod).

### Price engine (Sprint 3)

| Wijziging                                                 | Waarom                                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Tabel `price_checks` (enum `CheckTrigger`: DAILY, MANUAL) | Eén rij per controle (job-id = uniek `checkKey`): status, pogingen, statistieken    |
| `search_runs.priceCheckId` (FK, SET NULL)                 | Zoekruns en waarnemingen horen bij een controle (historiek per controle)            |
| `price_observations.alertEligible` (standaard false)      | Mag deze prijs een alert geven (beslist bij opslag door `@pricewatch/price-engine`) |
| CHECK `price_observations_eligible_shipping_check`        | Een alert-geschikte waarneming heeft altijd gekende verzendkosten                   |
| CHECK `price_checks_counters_check`                       | Tellers nooit negatief, geschikt ≤ gevonden                                         |
| Partiële index `outbox_events_unprocessed_idx`            | De outbox-relay leest enkel onverwerkte events                                      |

`price_checks` bewaart per controle: beste totaalprijs en aanbieding, beste prijs van de vorige
controle, historisch laagste (vóór deze controle), procentuele wijziging en aantal alerts.
Waarnemingen van vóór Sprint 3 hebben `alertEligible = false` en tellen niet als historiek.
`alerts.dedupeKey` is een SHA-256 (zie ARCHITECTURE.md, Sprint 3).

### Meldingen (Sprint 4)

- `notification_logs`: één rij per levering met unieke `deliveryKey`
  (`alert_<alertId>_<kanaal>[_<toestel>]` of `evt_<outboxId>_<kanaal>[_<toestel>]`), `kind`
  (`PRICE_ALERT`, `DAILY_REPORT`, `SYSTEM_ERROR`, `TEST`), optioneel `alertId`, `outboxEventId`
  en `pushSubscriptionId`, `claimedAt` (claim tijdens verzending), `attempts`, `lastAttemptAt`,
  `sentAt`, `errorMessage`. CHECKs: `attempts >= 0`, `SENT` vereist `sentAt`, een
  `PRICE_ALERT` in `PENDING` vereist een `alertId`.
- `push_subscriptions`: `userAgent`, `failureCount` (>= 0), `lastSuccessAt`, `updatedAt`.
- `outbox_events.dedupeKey` (uniek, optioneel): dagrapport `report_<user>_<datum>`, systeemfout
  `error_check_<checkKey>`, testmelding per gebruiker per minuut.
- `user_settings.dailyReport` (standaard uit).

### Migraties

| Migratie                              | Inhoud                                                        |
| ------------------------------------- | ------------------------------------------------------------- |
| `20261217175403_init`                 | `system_settings` (Sprint 0)                                  |
| `20261217223159_full_data_model`      | Volledig datamodel, constraints, limiet-trigger (Sprint 1)    |
| `20261218071500_discovery_provenance` | Herkomst en prijsintegriteit van discovery (Sprint 2)         |
| `20261218090000_price_engine`         | Prijscontroles, alert-geschiktheid, outbox-index (Sprint 3)   |
| `20261218120000_notifications`        | Leveringssleutels, meldingssoorten, push-onderhoud (Sprint 4) |

Lokaal: `pnpm db:migrate`. Productie: `docker compose --profile migrate run --rm migrate`.
De integratietests maken telkens een verse database `<db>_test` aan, passen alle migraties toe
met `prisma migrate deploy` en controleren dat er geen drift is met `schema.prisma`.
