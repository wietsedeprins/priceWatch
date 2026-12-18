# Architectuur

> Afgeleid uit `docs/spec/PriceWatch_OS_Technisch_Ontwikkelpakket_v1.0.pdf` (§1–3, §6).

## Functionele specificaties

| Onderdeel    | Specificatie                                                           |
| ------------ | ---------------------------------------------------------------------- |
| Gebruikers   | Eén initiële gebruiker; architectuur voorbereid op meerdere gebruikers |
| Producten    | Maximaal 25 actieve producten in de eerste versie                      |
| Zoeklanden   | BE, NL, DE en FR                                                       |
| Zoekmethode  | Automatische discovery via configureerbare providers                   |
| Frequentie   | Dagelijks om 07:00 lokale Belgische tijd                               |
| Notificaties | E-mail en Web Push                                                     |
| Conditie     | Nieuw als standaard; refurbished/used als uitbreidbare opties          |
| Dashboard    | Next.js, responsive PWA, Nederlands                                    |
| Valuta       | EUR                                                                    |
| Hosting      | Europese VPS met Docker Compose                                        |

### Kernfunctionaliteit

- Product toevoegen op naam, merk, modelnummer en/of EAN/GTIN.
- Automatisch relevante webshops en aanbiedingen ontdekken in vier landen.
- Identieke producten herkennen en verkeerde varianten afwijzen.
- Dagelijks prijzen, voorraad en verzendkosten controleren.
- Totale aankoopprijs voor levering in België berekenen.
- Prijswaarnemingen historisch bewaren en prijsgrafieken tonen.
- Waarschuwen wanneer een aanbieding onder de ingestelde drempel komt.
- Claude via MCP producten, drempels, controles en rapporten laten beheren.
- Handmatige actie "Controleer nu".

**Beperking:** automatische discovery is géén onbeperkte scraper. De engine combineert
zoek-API's, toegestane feeds, retailer-API's, JSON-LD en toegankelijke productpagina's.

## Technologie

Modulaire monoliet met afzonderlijke workers en een MCP-service.

| Component   | Technologie          | Verantwoordelijkheid                        |
| ----------- | -------------------- | ------------------------------------------- |
| Frontend    | Next.js + React      | Dashboard en PWA                            |
| Backend API | Fastify + TypeScript | Authenticatie, API, validatie               |
| Database    | PostgreSQL 17        | Gebruikers, producten, prijzen en historiek |
| ORM         | Prisma               | Type-safe databasebeheer                    |
| Queue       | Redis + BullMQ       | Geplande en asynchrone taken                |
| Browser     | Playwright           | Dynamische, toegankelijke webpagina's       |
| Validatie   | Zod                  | Validatie van externe invoer                |
| MCP         | MCP TypeScript SDK   | Claude-integratie                           |
| E-mail      | SMTP                 | Prijsalerts en rapporten                    |
| Push        | Web Push / VAPID     | Browsernotificaties                         |
| Grafieken   | Recharts             | Prijsverloop                                |
| Proxy       | Caddy                | HTTPS en reverse proxy                      |
| Deployment  | Docker Compose       | Lokale en VPS-installatie                   |

## Logische componenten

- **Web Dashboard** → Backend API.
- **Discovery Worker** → zoekproviders, productfeeds, JSON-LD en Playwright-adapter.
- **Price Engine** → normalisatie, prijsberekening, matching en drempelcontrole.
- **Scheduler** → dagelijkse jobs en handmatige controles via BullMQ.
- **Notification Worker** → e-mail, push, retries en afleverlogs.
- **MCP Server** → beveiligde backend API; nooit rechtstreeks naar PostgreSQL.
- **PostgreSQL** is de bron van waarheid; **Redis** beheert queues en jobstatus.

## Monorepo-structuur (doel)

```
pricewatch-os/
├── apps/
│   ├── web/
│   ├── api/
│   ├── worker/
│   └── notification-worker/
├── packages/
│   ├── database/
│   ├── shared/
│   ├── discovery/
│   ├── price-engine/
│   ├── notifications/
│   └── auth/
├── mcp/pricewatch-mcp/
├── infrastructure/{docker,caddy,backups,scripts}/
├── docs/
├── tests/integration/
├── tests/e2e/
├── docker-compose.yml
├── docker-compose.dev.yml
├── pnpm-workspace.yaml
├── package.json
├── .env.example
├── .gitignore
├── .mcp.json.example
├── CLAUDE.md
└── README.md
```

## Landprofielen

| Land      | Code | Valuta | Zoektalen           |
| --------- | ---- | ------ | ------------------- |
| België    | BE   | EUR    | Nederlands en Frans |
| Nederland | NL   | EUR    | Nederlands          |
| Duitsland | DE   | EUR    | Duits               |
| Frankrijk | FR   | EUR    | Frans               |

Elk landprofiel bevat vertaalde zoektermen, lokale domeinen, landinformatie, leverbaarheid
naar België, verzendkosten en productidentificatie. Vergelijk op de totale prijs die de
gebruiker daadwerkelijk betaalt bij levering in België.

## Dagelijkse planning

| Moment     | Actie                                               |
| ---------- | --------------------------------------------------- |
| 07:00      | Dagelijkse controle starten (Europe/Brussels)       |
| Daarna     | Zoekopdrachten per product en land uitvoeren        |
| Vervolgens | Aanbiedingen identificeren en varianten controleren |
| Vervolgens | Prijs, verzending en voorraad valideren             |
| Daarna     | Prijswaarnemingen opslaan en alerts evalueren       |
| Tot slot   | E-mail- en pushmeldingen versturen                  |

De scheduler moet zomer- en wintertijd correct verwerken. Gebruik BullMQ Job Schedulers
(`upsertJobScheduler`) met `tz: "Europe/Brussels"`, niet de oude repeatable-job-API.
Voorzie ook een handmatige "Controleer nu"-actie.

### Implementatie (Sprint 3)

- **Job Schedulers**: per gebruiker met actieve dagelijkse producten één scheduler
  `daily-check_<userId>` (`upsertJobScheduler`, `pattern` uit `user_settings.dailyCheckTime`,
  `tz` uit `user_settings.timezone`; standaard `0 7 * * *` in `Europe/Brussels`). Cron in de
  IANA-tijdzone houdt 07:00 lokale tijd vast over zomer- en wintertijd (07:00 = 05:00 UTC in de
  zomer, 06:00 UTC in de winter). Een onderhoudsjob `sync-schedulers` (elke 5 min + bij start)
  houdt schedulers in lijn met de instellingen en verwijdert die van gebruikers zonder dagelijkse
  producten.
- **Jobs** op de queue `price-check`: `daily-run` (fan-out: één `check-product` per actief
  dagelijks product), `check-product` (dagelijks of handmatig), `sync-schedulers`,
  `daily-report` en (Sprint 6) `retention` en `reconcile-outbox`.
  Job-ids zijn idempotentiesleutels (BullMQ weigert `:` in eigen ids): `check_<product>_<JJJJMMDD>`
  (één dagelijkse controle per lokale kalenderdag) en `manual_<product>_<minuut>`
  ("Controleer nu", dubbelklik-veilig). Retries: 4 pogingen, exponentiële backoff vanaf 30 s.
- **Locking en herstel**: Redis-lock per product (`pricewatch:lock:price-check:<id>`, eigenaar =
  job-id, zodat een herstarte job zijn eigen lock overneemt); BullMQ-stalled-detectie
  (`lockDuration` 5 min, `maxStalledCount` 2) zet jobs van een gestorven worker terug in de wachtrij.
  Een `price_checks`-rij per job-id maakt de controle hervatbaar: opgeslagen zoekruns worden
  hergebruikt (`runKey`), een afgeronde controle wordt nooit opnieuw geëvalueerd.
- **Evaluatie** (`packages/price-engine`, zonder database): enkel waarnemingen die
  _alert-geschikt_ zijn tellen (geverifieerde match, gekende verzendkosten, EUR, op voorraad,
  incl. btw, levert in België) binnen de landen en conditie van het product. Regels:

  | Regel              | Voorwaarde                                                       |
  | ------------------ | ---------------------------------------------------------------- |
  | `BELOW_THRESHOLD`  | beste totaalprijs < drempel                                      |
  | `EQUALS_THRESHOLD` | beste totaalprijs ≤ drempel (drempel bereikt)                    |
  | `PERCENTAGE_DROP`  | daling ≥ percentage t.o.v. de beste prijs van de vorige controle |
  | `NEW_LOWEST_PRICE` | beste totaalprijs < historisch laagste (vereist historiek)       |
  | `NEW_OFFER`        | geschikte aanbieding voor het eerst gezien (vereist historiek)   |

  Percentages en vergelijkingen zijn exact (gehele centen/honderdsten, BigInt).

- **Alerts en outbox**: in één transactie (met `pg_advisory_xact_lock` per product) worden alert,
  `alert_events` en `outbox_events` (`alert.created`) aangemaakt samen met het resultaat van de
  controle. `dedupeKey` = SHA-256 van gebruiker, product, aanbieding, regeltype, prijsniveau (centen)
  en regelparameters; uniek in de database, dus geen dubbele alerts over retries en controles heen.
- **Outbox-relay** (worker, elke 5 s): `FOR UPDATE SKIP LOCKED`, job-id `outbox_<eventId>` op de
  queue `notifications`; verzending door de notification-worker (Sprint 4, hieronder).
- **Logs**: gestructureerde logs per stap (gestart, discovery, geëvalueerd, alerts, dedupe) en
  het controlelogboek `price_checks` (via `GET /api/products/:id/checks`).

## Dashboard (Sprint 5)

Responsieve Nederlandstalige Next.js-app (`apps/web`): server components roepen de API aan met
het sessietoken uit de httpOnly-cookie; mutaties gaan via de BFF-proxy `/api/pw/*` (allowlist).

| Pagina                     | Inhoud                                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `/`                        | Kerncijfers (x/25 producten, onder doelprijs, besparing, alerts), producttabel, recente alerts, "Alles nu controleren" |
| `/producten`               | Lijst met zoeken, land- en statusfilter, limietindicator                                                               |
| `/producten/nieuw`         | Product toevoegen (EAN/MPN, landen, conditie, frequentie, doelprijs)                                                   |
| `/producten/[id]`          | Statistiek, Recharts-grafiek (periode, land), aanbiedingen per land, prijsregels, "Controleer nu", deactiveren         |
| `/producten/[id]/bewerken` | Product wijzigen                                                                                                       |
| `/alerts`                  | Actieve/alle alerts, afhandelen                                                                                        |
| `/meldingen`               | Push op dit toestel, testmelding, e-mailkanalen, dagrapport, leveringslog                                              |
| `/zoekbronnen`             | Bronnen met statistiek (beheerder: aan/uit), recente zoekopdrachten                                                    |
| `/instellingen`            | Naam, tijdzone, tijdstip dagelijkse controle, dagrapport                                                               |
| `/systeem`                 | Diensten, wachtrij, planning, controles en meldingen (24 u)                                                            |

## MCP-server (Sprint 5)

Zie `docs/MCP.md`: 16 tools, 4 resources, 3 prompts; STDIO lokaal en Streamable HTTP achter
Caddy; uitsluitend via de backend API met de API-sleutel van de aanroeper.

## Meldingen (Sprint 4)

- **`packages/notifications`** (zonder database): Nederlandstalige HTML- en tekstsjablonen
  (prijsalert, dagrapport, systeemfout, testmelding; responsieve tabel-layout, alles geëscaped),
  minimale push-payloads, `SmtpEmailSender` (nodemailer, STARTTLS, Message-ID afgeleid van de
  leveringssleutel) en `WebPushSender` (web-push, VAPID, endpoint-allowlist). Tests gebruiken
  `MemoryEmailSender`/`MemoryPushSender`.
- **Outbox-events**: `alert.created` (prijsalert), `report.daily` (opt-in dagrapport: de dagelijkse
  run plant een vertraagde job `report_<user>_<JJJJMMDD>` 90 min later), `system.error` (laatste
  mislukte poging van een prijscontrole, in dezelfde transactie als de FAILED-status) en
  `notification.test`.
- **Notification-worker** (`deliverOutboxEvent`): per actief kanaal (en per actief toestel bij Web
  Push) één `notification_logs`-rij met unieke `deliveryKey`. Een levering wordt geclaimd
  (`claimedAt`, verloopt na 5 min) vóór verzending en daarna als `SENT` of `FAILED` gemarkeerd;
  al verzonden leveringen worden overgeslagen, dus retries en dubbele jobs sturen niets dubbel.
  Tijdelijke fouten laten de BullMQ-job opnieuw proberen (5 pogingen, exponentiële backoff);
  permanente fouten (SMTP 5xx, push 400/401/403/413) niet. 404/410 verwijdert het toestel.
  De alertstatus wordt `SENT`, `PARTIAL` of `FAILED` met een `alert_events`-rij.
- **PWA** (`apps/web`): manifest (`/manifest.webmanifest`), iconen, service worker `/sw.js`
  (push tonen, klik opent/focust de app op een app-relatief pad, `pushsubscriptionchange` laat de
  pagina opnieuw registreren). Pagina's `/login`, `/meldingen` (push aan/uit per toestel,
  testmelding, kanalen, leveringslogboek) en `/alerts`. De browser praat met Next.js-route-handlers
  (BFF) die met het sessietoken uit een httpOnly-cookie naar de interne API doorsturen.

## Discovery Engine (`packages/discovery`)

Providers implementeren één gemeenschappelijke interface, zodat een zoekprovider later
vervangen kan worden zonder backend of MCP te herschrijven.

**Providerprioriteiten**

1. Search API: nieuwe aanbiedingen en webshops ontdekken.
2. Officiële productfeeds en retailer-API's: gestructureerde product- en prijsdata.
3. Schema.org / JSON-LD: productgegevens uit toegankelijke productpagina's.
4. Playwright: pagina's die JavaScript vereisen.
5. Product matching: EAN, GTIN, fabrikantnummer, model en productvariant controleren.

```
packages/discovery/
├── src/
│   ├── index.ts
│   ├── discovery.service.ts
│   ├── query/{query-builder,translations,country-profiles}.ts
│   ├── providers/{provider.interface,search-api.provider,jsonld.provider,feed.provider,playwright.provider}.ts
│   ├── matching/{ean-matcher,model-matcher,variant-detector,confidence}.ts
│   ├── pricing/{price-extractor,shipping-calculator,total-price}.ts
│   └── safety/{domain-policy,rate-limiter,robots-policy}.ts
└── tests/
```

```ts
export type SearchCountry = "BE" | "NL" | "DE" | "FR";

export interface SearchQuery {
  productName: string;
  brand?: string;
  model?: string;
  ean?: string;
  country: SearchCountry;
  language: "nl" | "fr" | "de";
}

export interface DiscoveredOffer {
  title: string;
  url: string;
  retailerName?: string;
  productPrice?: number; // NB: in backend/DB altijd naar Decimal omzetten
  shippingCost?: number; // undefined = UNKNOWN, nooit 0 aannemen
  currency: string;
  country: SearchCountry;
  ean?: string;
  model?: string;
  inStock?: boolean;
  condition?: "NEW" | "USED" | "REFURBISHED";
}

export interface DiscoveryProvider {
  name: string;
  search(query: SearchQuery): Promise<DiscoveredOffer[]>;
}
```

### Implementatie (Sprint 2)

```
packages/discovery/src/
├── provider.interface.ts      # ProductTarget, SearchQuery, DiscoveredOffer, DiscoveryProvider
├── discovery.service.ts       # providers per land/taal, evaluatie, deduplicatie, rapport
├── factory.ts                 # discoveryEnvSchema + createDiscovery() (configuratie via env)
├── query/                     # landprofielen, vertalingen (nl/fr/de), query-builder
├── providers/                 # search-api (Brave), feed, jsonld, playwright, mock
├── extract/                   # JSON-LD/Open Graph, Google-Merchant-feeds (XML/TSV), pagina-extractor
├── matching/                  # ean-matcher, model-matcher, variant-detector, confidence
├── pricing/                   # price-extractor, shipping-calculator, total-price
├── safety/                    # domain-policy (SSRF/CAPTCHA), robots-policy, rate-limiter
├── http/fetcher.ts            # PoliteFetcher: enige weg naar externe pagina's
└── retailer/                  # retaileridentiteit per geregistreerd domein
```

**Pijplijn per gevolgd product:** de worker laadt doel (naam, merk, model, EAN, MPN, staat),
landen en gekende aanbiedings-URL's → per land en zoektaal (BE: nl + fr) draaien de providers op
prioriteit, elk met een tijdsbudget → elk resultaat wordt geëvalueerd → deduplicatie (canonieke
URL, retailer + GTIN/SKU) → opslag in één transactie per run (`apps/worker/src/discovery`).

| Provider              | Bron                                     | Wanneer                                              |
| --------------------- | ---------------------------------------- | ---------------------------------------------------- |
| `search-api:brave`    | Brave Search API → productpagina's       | `SEARCH_PROVIDER=brave` (+ `SEARCH_API_KEY`)         |
| `feed:<naam>`         | Officiële productfeeds (Google Merchant) | Ingeschakelde `search_sources` van type PRODUCT_FEED |
| `jsonld`              | Gekende aanbiedingspagina's (JSON-LD)    | Altijd, voor eerder gevonden URL's                   |
| Playwright (renderer) | Pagina's die JavaScript vereisen         | `DISCOVERY_PLAYWRIGHT_ENABLED=true`, optioneel       |
| `mock`                | Deterministische testdata                | Tests en lokaal (`SEARCH_PROVIDER=mock`)             |

Zoekresultaten leveren enkel URL's: prijzen komen altijd uit de productpagina of feed zelf,
nooit uit zoeksnippets. **Evaluatie** (afwijzing met Nederlandse reden, bewaard in
`search_results`): geen/ongeldige prijs, valuta ≠ EUR of onbekend, prijs excl. btw, levert
expliciet niet in België, tegenstrijdige EAN of modelnummer, andere variant (capaciteit,
schermmaat, inhoud, gewicht, kleur, Pro/Max/…-uitvoering, verpakkingsaantal), accessoire,
andere staat, of score < 70. **Verzending naar België**: expliciet door de bron → gratis-
verzenddrempel → geconfigureerd retailerprofiel → anders `UNKNOWN`. Kortingscodes worden nooit
toegepast. **Geverifieerd** = geaccepteerd en score ≥ `DISCOVERY_MIN_VERIFIED_SCORE` (85);
alerts vereisen daarnaast gekende verzendkosten (Sprint 3).

### Matching en betrouwbaarheid

| Identificatie            | Indicatieve score | Behandeling                 |
| ------------------------ | ----------------- | --------------------------- |
| Exacte EAN/GTIN          | 100               | Sterke match                |
| Exact modelnummer        | 95                | Sterke match                |
| Merk + model + kenmerken | 85                | Mogelijk alert na validatie |
| Productnaam + kenmerken  | 70                | Extra controle vereist      |
| Alleen naamovereenkomst  | 40                | Niet gebruiken voor alerts  |

Een score alleen volstaat niet. Tegenstrijdige EAN's, opslagcapaciteiten, maten of andere
belangrijke productvarianten leiden altijd tot afwijzing. Alerts vereisen een geverifieerde
aanbieding en een match die aan de ingestelde minimumcriteria voldoet.

### Prijsregels

- Gebruik Decimal in backend en database; geen floating point voor financiële opslag.
- Totale prijs = productprijs + verzendkosten + verplichte bijkomende kosten.
- Onbekende verzendkosten zijn UNKNOWN en worden nooit stilzwijgend nul.
- Controleer btw inclusief/exclusief, kortingscodes, gratis verzending vanaf drempel en leverbaarheid.
- Bewaar bron-URL, tijdstip, land, prijs, voorraadstatus en extractieherkomst.
- Respecteer websitevoorwaarden, robots-beleid en rate limits; geen CAPTCHA- of authenticatieomzeiling.

## Containers

| Container           | Functie             | Publiek bereikbaar     |
| ------------------- | ------------------- | ---------------------- |
| web                 | Dashboard           | Via Caddy              |
| api                 | Backend             | Intern                 |
| worker              | Prijscontroles      | Intern                 |
| notification-worker | E-mail en push      | Intern                 |
| mcp                 | Claude-integratie   | Beveiligde Caddy-route |
| postgres            | Database            | Nee                    |
| redis               | Queue               | Nee                    |
| caddy               | HTTPS/reverse proxy | 80 en 443              |

Poorten: web 3000, api 3001, worker 3002 (health), notification-worker 3003 (health), mcp 3005.

Netwerken (Sprint 6): `backend` is intern (geen internettoegang) en verbindt alle diensten;
`egress` geeft alleen de worker (webshops, zoek-API), de notification-worker (SMTP, pushdiensten)
en Caddy (ACME) toegang naar buiten.

## Onderhoud en herstel (Sprint 6)

Naast de dagelijkse schedulers houdt de worker drie onderhoudsschedulers op de queue
`price-check` aan (`ensureMaintenanceSchedulers`: bij start en elke 5 minuten, alleen
aangemaakt als ze ontbreken of gewijzigd zijn, zodat ze na Redis-dataverlies vanzelf terugkomen):

| Scheduler          | Job                | Wanneer               | Doel                                                         |
| ------------------ | ------------------ | --------------------- | ------------------------------------------------------------ |
| `sync-schedulers`  | `sync-schedulers`  | elke 5 min            | dagelijkse schedulers in lijn met `user_settings`            |
| `retention`        | `retention`        | 03:30 Europe/Brussels | oude gegevens in eindtoestand verwijderen (batches)          |
| `reconcile-outbox` | `reconcile-outbox` | elke 10 min           | verwerkte outbox-events zonder job in Redis opnieuw plaatsen |

`reconcile-outbox` kijkt naar events die 10 minuten tot 6 dagen geleden doorgezet zijn (voltooide
meldingsjobs blijven 7 dagen bewaard, dus een ontbrekende job is echt verloren) en plaatst ze
opnieuw met dezelfde job-id; levering is idempotent per `deliveryKey`.

Back-ups draaien op de host (cron), niet in een container: `infrastructure/backups/backup.sh`
gebruikt `pg_dump` in de postgres-container; zie [OPERATIONS_MANUAL.md](OPERATIONS_MANUAL.md).
