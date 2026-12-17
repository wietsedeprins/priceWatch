# Databaseontwerp

> Afgeleid uit spec §4. Het schema hieronder is de **referentiekern**; de implementatie
> (Sprint 1) voegt migraties, indexen, unieke constraints, tenant-isolatie, outbox en
> notificatie-idempotentie toe.

De database is multi-user-ready, ook al start PriceWatch met één account. Persoonlijke
gegevens worden aan `user_id` gekoppeld.

## Tabellen

| Groep            | Tabellen                                                     |
| ---------------- | ------------------------------------------------------------ |
| Gebruikers       | users, user_settings                                         |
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
```

## Aanvullende implementatieregels

- Deterministische `dedupeKey` op basis van gebruiker, product, aanbieding, regeltype en prijsniveau.
- Alerts en outbox-events transactioneel aanmaken.
- Unieke constraints voor notificatieleveringen om dubbele verzending te voorkomen.
- Push-subscriptions en gevoelige endpoints beveiligen; API-sleutels als secrets beheren.
- Limiet van 25 actieve producten server-side afdwingen (ook via API en MCP).
- Tenant-gebonden unieke constraints toevoegen waar nodig. Het `@@unique([type, value])`
  op `ProductIdentifier` is globaal en moet bij commerciële multi-tenant inzet herzien worden.

## Aandachtspunten bij implementatie (open punten)

- **Prisma-versie (beslist in Sprint 0):** Prisma **7.10.1**, exact gepind. Gevolgen t.o.v.
  het referentieschema hieronder:
  - generator `prisma-client` (niet `prisma-client-js`) met `output = "../src/generated/prisma"`;
  - geen `url` in het `datasource`-blok: de URL staat in `packages/database/prisma.config.ts`;
  - runtime via driver adapter `@prisma/adapter-pg` (`createPrismaClient()`), geen Rust-engine.
    Upgrade later bewust (alle drie de Prisma-pakketten samen).
- Sprint 0 bevat enkel `system_settings` (migratie `init`); het volledige model volgt in Sprint 1.
- `NotificationLog` heeft in de referentie enkel een index op `(alertId, channelId)`;
  maak hiervan (of van een expliciete idempotency key) een **unieke** constraint.
- `role` is een `String`; overweeg een enum.
- Snake_case tabelnamen (`@@map`) zijn consistent met de tabellenlijst hierboven.

## Referentie Prisma-schema

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum ProductCondition { NEW REFURBISHED USED }
enum CheckFrequency { DAILY MANUAL }
enum SearchStatus { PENDING RUNNING COMPLETED PARTIAL FAILED }
enum AlertStatus { PENDING SENT PARTIAL FAILED RESOLVED }
enum AlertRuleType {
  BELOW_THRESHOLD EQUALS_THRESHOLD PERCENTAGE_DROP
  NEW_LOWEST_PRICE NEW_OFFER
}
enum NotificationType { EMAIL WEB_PUSH }
enum NotificationStatus { PENDING SENT FAILED }
enum SourceType { SEARCH_API RETAILER_API PRODUCT_FEED JSON_LD BROWSER }

model User {
  id                   String                @id @default(uuid()) @db.Uuid
  email                String                @unique
  passwordHash         String?
  name                 String?
  role                 String                @default("USER")
  active               Boolean               @default(true)
  createdAt            DateTime              @default(now())
  updatedAt            DateTime              @updatedAt
  settings             UserSettings?
  trackedProducts      TrackedProduct[]
  notificationChannels NotificationChannel[]
  pushSubscriptions    PushSubscription[]
  auditLogs            AuditLog[]
}

model UserSettings {
  id             String @id @default(uuid()) @db.Uuid
  userId         String @unique @db.Uuid
  timezone       String @default("Europe/Brussels")
  locale         String @default("nl-BE")
  currency       String @default("EUR")
  dailyCheckTime String @default("07:00")
  productLimit   Int    @default(25)
  user           User   @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model Product {
  id              String              @id @default(uuid()) @db.Uuid
  name            String
  brand           String?
  model           String?
  description     String?
  category        String?
  imageUrl        String?
  condition       ProductCondition    @default(NEW)
  createdAt       DateTime            @default(now())
  updatedAt       DateTime            @updatedAt
  identifiers     ProductIdentifier[]
  trackedProducts TrackedProduct[]
  offers          ProductOffer[]
}

model ProductIdentifier {
  id        String  @id @default(uuid()) @db.Uuid
  productId String  @db.Uuid
  type      String
  value     String
  country   String?
  product   Product @relation(fields: [productId], references: [id], onDelete: Cascade)
  @@unique([type, value])
  @@index([productId])
}

model TrackedProduct {
  id         String         @id @default(uuid()) @db.Uuid
  userId     String         @db.Uuid
  productId  String         @db.Uuid
  active     Boolean        @default(true)
  frequency  CheckFrequency @default(DAILY)
  countries  String[]       @default(["BE", "NL", "DE", "FR"])
  addedAt    DateTime       @default(now())
  updatedAt  DateTime       @updatedAt
  user       User           @relation(fields: [userId], references: [id], onDelete: Cascade)
  product    Product        @relation(fields: [productId], references: [id])
  priceRules PriceRule[]
  searchRuns SearchRun[]
  alerts     Alert[]
  @@unique([userId, productId])
  @@index([userId, active])
}

model PriceRule {
  id               String         @id @default(uuid()) @db.Uuid
  trackedProductId String         @db.Uuid
  type             AlertRuleType
  thresholdPrice   Decimal?       @db.Decimal(12, 2)
  percentage       Decimal?       @db.Decimal(5, 2)
  enabled          Boolean        @default(true)
  createdAt        DateTime       @default(now())
  updatedAt        DateTime       @updatedAt
  trackedProduct   TrackedProduct @relation(fields: [trackedProductId], references: [id], onDelete: Cascade)
  @@index([trackedProductId, enabled])
}

model Retailer {
  id        String           @id @default(uuid()) @db.Uuid
  name      String
  country   String?
  baseUrl   String
  active    Boolean          @default(true)
  createdAt DateTime         @default(now())
  domains   RetailerDomain[]
  offers    ProductOffer[]
}

model RetailerDomain {
  id         String   @id @default(uuid()) @db.Uuid
  retailerId String   @db.Uuid
  domain     String   @unique
  country    String?
  retailer   Retailer @relation(fields: [retailerId], references: [id], onDelete: Cascade)
}

model ProductOffer {
  id            String             @id @default(uuid()) @db.Uuid
  productId     String             @db.Uuid
  retailerId    String             @db.Uuid
  productUrl    String
  retailerSku   String?
  productPrice  Decimal            @db.Decimal(12, 2)
  shippingCost  Decimal?           @db.Decimal(12, 2)
  totalPrice    Decimal            @db.Decimal(12, 2)
  currency      String             @default("EUR")
  country       String
  condition     ProductCondition   @default(NEW)
  inStock       Boolean?
  matchScore    Decimal?           @db.Decimal(5, 2)
  verifiedAt    DateTime?
  lastCheckedAt DateTime?
  active        Boolean            @default(true)
  createdAt     DateTime           @default(now())
  updatedAt     DateTime           @updatedAt
  product       Product            @relation(fields: [productId], references: [id])
  retailer      Retailer           @relation(fields: [retailerId], references: [id])
  observations  PriceObservation[]
  alerts        Alert[]
  @@unique([productId, retailerId, productUrl])
  @@index([productId, totalPrice])
  @@index([country, active])
}

model PriceObservation {
  id           BigInt       @id @default(autoincrement())
  offerId      String       @db.Uuid
  productPrice Decimal      @db.Decimal(12, 2)
  shippingCost Decimal?     @db.Decimal(12, 2)
  totalPrice   Decimal      @db.Decimal(12, 2)
  currency     String       @default("EUR")
  inStock      Boolean?
  observedAt   DateTime     @default(now())
  offer        ProductOffer @relation(fields: [offerId], references: [id], onDelete: Cascade)
  @@index([offerId, observedAt(sort: Desc)])
}

model SearchSource {
  id         String      @id @default(uuid()) @db.Uuid
  name       String
  type       SourceType
  baseUrl    String?
  enabled    Boolean     @default(true)
  country    String?
  priority   Int         @default(100)
  config     Json?
  createdAt  DateTime    @default(now())
  searchRuns SearchRun[]
}

model SearchRun {
  id               String         @id @default(uuid()) @db.Uuid
  trackedProductId String         @db.Uuid
  sourceId         String?        @db.Uuid
  status           SearchStatus   @default(PENDING)
  query            String
  country          String
  resultsFound     Int            @default(0)
  resultsAccepted  Int            @default(0)
  errorMessage     String?
  startedAt        DateTime?
  finishedAt       DateTime?
  createdAt        DateTime       @default(now())
  trackedProduct   TrackedProduct @relation(fields: [trackedProductId], references: [id], onDelete: Cascade)
  source           SearchSource?  @relation(fields: [sourceId], references: [id])
  results          SearchResult[]
  @@index([trackedProductId, createdAt])
}

model SearchResult {
  id              String    @id @default(uuid()) @db.Uuid
  searchRunId     String    @db.Uuid
  productUrl      String
  title           String
  extractedData   Json?
  matchScore      Decimal?  @db.Decimal(5, 2)
  accepted        Boolean   @default(false)
  rejectionReason String?
  createdAt       DateTime  @default(now())
  searchRun       SearchRun @relation(fields: [searchRunId], references: [id], onDelete: Cascade)
  @@index([searchRunId, accepted])
}

model Alert {
  id               String            @id @default(uuid()) @db.Uuid
  trackedProductId String            @db.Uuid
  offerId          String?           @db.Uuid
  ruleType         AlertRuleType
  observedPrice    Decimal           @db.Decimal(12, 2)
  thresholdPrice   Decimal?          @db.Decimal(12, 2)
  status           AlertStatus       @default(PENDING)
  dedupeKey        String            @unique
  createdAt        DateTime          @default(now())
  resolvedAt       DateTime?
  trackedProduct   TrackedProduct    @relation(fields: [trackedProductId], references: [id])
  offer            ProductOffer?     @relation(fields: [offerId], references: [id])
  events           AlertEvent[]
  notifications    NotificationLog[]
  @@index([trackedProductId, createdAt])
}

model AlertEvent {
  id        String   @id @default(uuid()) @db.Uuid
  alertId   String   @db.Uuid
  eventType String
  payload   Json?
  createdAt DateTime @default(now())
  alert     Alert    @relation(fields: [alertId], references: [id], onDelete: Cascade)
}

model NotificationChannel {
  id          String            @id @default(uuid()) @db.Uuid
  userId      String            @db.Uuid
  type        NotificationType
  destination String
  enabled     Boolean           @default(true)
  createdAt   DateTime          @default(now())
  user        User              @relation(fields: [userId], references: [id], onDelete: Cascade)
  logs        NotificationLog[]
}

model PushSubscription {
  id        String    @id @default(uuid()) @db.Uuid
  userId    String    @db.Uuid
  endpoint  String    @unique
  p256dh    String
  auth      String
  expiresAt DateTime?
  active    Boolean   @default(true)
  createdAt DateTime  @default(now())
  user      User      @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model NotificationLog {
  id           String              @id @default(uuid()) @db.Uuid
  alertId      String              @db.Uuid
  channelId    String              @db.Uuid
  status       NotificationStatus  @default(PENDING)
  providerId   String?
  errorMessage String?
  sentAt       DateTime?
  createdAt    DateTime            @default(now())
  alert        Alert               @relation(fields: [alertId], references: [id])
  channel      NotificationChannel @relation(fields: [channelId], references: [id])
  @@index([alertId, channelId])
}

model AuditLog {
  id         String   @id @default(uuid()) @db.Uuid
  userId     String?  @db.Uuid
  actor      String
  action     String
  entityType String
  entityId   String?
  metadata   Json?
  createdAt  DateTime @default(now())
  user       User?    @relation(fields: [userId], references: [id], onDelete: SetNull)
  @@index([userId, createdAt])
}

model SystemSetting {
  key       String   @id
  value     Json
  updatedAt DateTime @updatedAt
}

model OutboxEvent {
  id          String    @id @default(uuid()) @db.Uuid
  eventType   String
  aggregateId String    @db.Uuid
  payload     Json
  processedAt DateTime?
  attempts    Int       @default(0)
  createdAt   DateTime  @default(now())
  @@index([processedAt, createdAt])
}
```
