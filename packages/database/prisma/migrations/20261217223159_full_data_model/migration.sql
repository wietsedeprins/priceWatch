-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "Country" AS ENUM ('BE', 'NL', 'DE', 'FR');

-- CreateEnum
CREATE TYPE "ProductCondition" AS ENUM ('NEW', 'REFURBISHED', 'USED');

-- CreateEnum
CREATE TYPE "IdentifierType" AS ENUM ('EAN', 'GTIN', 'MPN', 'UPC');

-- CreateEnum
CREATE TYPE "CheckFrequency" AS ENUM ('DAILY', 'MANUAL');

-- CreateEnum
CREATE TYPE "SearchStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('PENDING', 'SENT', 'PARTIAL', 'FAILED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "AlertRuleType" AS ENUM ('BELOW_THRESHOLD', 'EQUALS_THRESHOLD', 'PERCENTAGE_DROP', 'NEW_LOWEST_PRICE', 'NEW_OFFER');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('EMAIL', 'WEB_PUSH');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "SourceType" AS ENUM ('SEARCH_API', 'RETAILER_API', 'PRODUCT_FEED', 'JSON_LD', 'BROWSER');

-- AlterTable
ALTER TABLE "system_settings" ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT,
    "name" TEXT,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_settings" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Europe/Brussels',
    "locale" TEXT NOT NULL DEFAULT 'nl-BE',
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "dailyCheckTime" TEXT NOT NULL DEFAULT '07:00',
    "productLimit" INTEGER NOT NULL DEFAULT 25,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[],
    "expiresAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "brand" TEXT,
    "model" TEXT,
    "description" TEXT,
    "category" TEXT,
    "imageUrl" TEXT,
    "condition" "ProductCondition" NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_identifiers" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "type" "IdentifierType" NOT NULL,
    "value" TEXT NOT NULL,
    "country" "Country",

    CONSTRAINT "product_identifiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracked_products" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "frequency" "CheckFrequency" NOT NULL DEFAULT 'DAILY',
    "countries" "Country"[] DEFAULT ARRAY['BE', 'NL', 'DE', 'FR']::"Country"[],
    "addedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tracked_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_rules" (
    "id" UUID NOT NULL,
    "trackedProductId" UUID NOT NULL,
    "type" "AlertRuleType" NOT NULL,
    "thresholdPrice" DECIMAL(12,2),
    "percentage" DECIMAL(5,2),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "price_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retailers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "country" "Country",
    "baseUrl" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retailers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retailer_domains" (
    "id" UUID NOT NULL,
    "retailerId" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "country" "Country",

    CONSTRAINT "retailer_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_offers" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "retailerId" UUID NOT NULL,
    "productUrl" TEXT NOT NULL,
    "retailerSku" TEXT,
    "productPrice" DECIMAL(12,2) NOT NULL,
    "shippingCost" DECIMAL(12,2),
    "totalPrice" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "country" "Country" NOT NULL,
    "condition" "ProductCondition" NOT NULL DEFAULT 'NEW',
    "inStock" BOOLEAN,
    "matchScore" DECIMAL(5,2),
    "verifiedAt" TIMESTAMPTZ(3),
    "lastCheckedAt" TIMESTAMPTZ(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "product_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_observations" (
    "id" BIGSERIAL NOT NULL,
    "offerId" UUID NOT NULL,
    "productPrice" DECIMAL(12,2) NOT NULL,
    "shippingCost" DECIMAL(12,2),
    "totalPrice" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "inStock" BOOLEAN,
    "sourceUrl" TEXT,
    "extractionMethod" "SourceType",
    "observedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_sources" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" "SourceType" NOT NULL,
    "baseUrl" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "country" "Country",
    "priority" INTEGER NOT NULL DEFAULT 100,
    "config" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_runs" (
    "id" UUID NOT NULL,
    "trackedProductId" UUID NOT NULL,
    "sourceId" UUID,
    "status" "SearchStatus" NOT NULL DEFAULT 'PENDING',
    "query" TEXT NOT NULL,
    "country" "Country" NOT NULL,
    "resultsFound" INTEGER NOT NULL DEFAULT 0,
    "resultsAccepted" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_results" (
    "id" UUID NOT NULL,
    "searchRunId" UUID NOT NULL,
    "productUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "extractedData" JSONB,
    "matchScore" DECIMAL(5,2),
    "accepted" BOOLEAN NOT NULL DEFAULT false,
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" UUID NOT NULL,
    "trackedProductId" UUID NOT NULL,
    "offerId" UUID,
    "ruleType" "AlertRuleType" NOT NULL,
    "observedPrice" DECIMAL(12,2) NOT NULL,
    "thresholdPrice" DECIMAL(12,2),
    "status" "AlertStatus" NOT NULL DEFAULT 'PENDING',
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMPTZ(3),

    CONSTRAINT "alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_events" (
    "id" UUID NOT NULL,
    "alertId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_channels" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "destination" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_logs" (
    "id" UUID NOT NULL,
    "alertId" UUID NOT NULL,
    "channelId" UUID NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "providerId" TEXT,
    "errorMessage" TEXT,
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "aggregateId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "processedAt" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_settings_userId_key" ON "user_settings"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tokenHash_key" ON "sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_keyHash_key" ON "api_keys"("keyHash");

-- CreateIndex
CREATE INDEX "api_keys_userId_idx" ON "api_keys"("userId");

-- CreateIndex
CREATE INDEX "product_identifiers_productId_idx" ON "product_identifiers"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "product_identifiers_type_value_key" ON "product_identifiers"("type", "value");

-- CreateIndex
CREATE INDEX "tracked_products_userId_active_idx" ON "tracked_products"("userId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "tracked_products_userId_productId_key" ON "tracked_products"("userId", "productId");

-- CreateIndex
CREATE INDEX "price_rules_trackedProductId_enabled_idx" ON "price_rules"("trackedProductId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "price_rules_trackedProductId_type_key" ON "price_rules"("trackedProductId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "retailer_domains_domain_key" ON "retailer_domains"("domain");

-- CreateIndex
CREATE INDEX "retailer_domains_retailerId_idx" ON "retailer_domains"("retailerId");

-- CreateIndex
CREATE INDEX "product_offers_productId_totalPrice_idx" ON "product_offers"("productId", "totalPrice");

-- CreateIndex
CREATE INDEX "product_offers_country_active_idx" ON "product_offers"("country", "active");

-- CreateIndex
CREATE UNIQUE INDEX "product_offers_productId_retailerId_productUrl_key" ON "product_offers"("productId", "retailerId", "productUrl");

-- CreateIndex
CREATE INDEX "price_observations_offerId_observedAt_idx" ON "price_observations"("offerId", "observedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "search_sources_name_key" ON "search_sources"("name");

-- CreateIndex
CREATE INDEX "search_runs_trackedProductId_createdAt_idx" ON "search_runs"("trackedProductId", "createdAt");

-- CreateIndex
CREATE INDEX "search_results_searchRunId_accepted_idx" ON "search_results"("searchRunId", "accepted");

-- CreateIndex
CREATE UNIQUE INDEX "alerts_dedupeKey_key" ON "alerts"("dedupeKey");

-- CreateIndex
CREATE INDEX "alerts_trackedProductId_createdAt_idx" ON "alerts"("trackedProductId", "createdAt");

-- CreateIndex
CREATE INDEX "alerts_status_idx" ON "alerts"("status");

-- CreateIndex
CREATE INDEX "alert_events_alertId_idx" ON "alert_events"("alertId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_channels_userId_type_destination_key" ON "notification_channels"("userId", "type", "destination");

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "push_subscriptions_userId_idx" ON "push_subscriptions"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "notification_logs_alertId_channelId_key" ON "notification_logs"("alertId", "channelId");

-- CreateIndex
CREATE INDEX "audit_logs_userId_createdAt_idx" ON "audit_logs"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "outbox_events_processedAt_createdAt_idx" ON "outbox_events"("processedAt", "createdAt");

-- AddForeignKey
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_identifiers" ADD CONSTRAINT "product_identifiers_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracked_products" ADD CONSTRAINT "tracked_products_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracked_products" ADD CONSTRAINT "tracked_products_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_rules" ADD CONSTRAINT "price_rules_trackedProductId_fkey" FOREIGN KEY ("trackedProductId") REFERENCES "tracked_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retailer_domains" ADD CONSTRAINT "retailer_domains_retailerId_fkey" FOREIGN KEY ("retailerId") REFERENCES "retailers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_offers" ADD CONSTRAINT "product_offers_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_offers" ADD CONSTRAINT "product_offers_retailerId_fkey" FOREIGN KEY ("retailerId") REFERENCES "retailers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "product_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_runs" ADD CONSTRAINT "search_runs_trackedProductId_fkey" FOREIGN KEY ("trackedProductId") REFERENCES "tracked_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_runs" ADD CONSTRAINT "search_runs_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "search_sources"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_results" ADD CONSTRAINT "search_results_searchRunId_fkey" FOREIGN KEY ("searchRunId") REFERENCES "search_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_trackedProductId_fkey" FOREIGN KEY ("trackedProductId") REFERENCES "tracked_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "product_offers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "notification_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =====================================================================
-- Hand-written constraints (not expressible in the Prisma schema)
-- =====================================================================

-- Money and scores are never negative; percentages are 0-100.
ALTER TABLE "product_offers"
  ADD CONSTRAINT "product_offers_prices_non_negative"
    CHECK ("productPrice" >= 0 AND ("shippingCost" IS NULL OR "shippingCost" >= 0) AND "totalPrice" >= 0),
  ADD CONSTRAINT "product_offers_match_score_range"
    CHECK ("matchScore" IS NULL OR ("matchScore" >= 0 AND "matchScore" <= 100)),
  ADD CONSTRAINT "product_offers_currency_iso"
    CHECK ("currency" ~ '^[A-Z]{3}$');

ALTER TABLE "price_observations"
  ADD CONSTRAINT "price_observations_prices_non_negative"
    CHECK ("productPrice" >= 0 AND ("shippingCost" IS NULL OR "shippingCost" >= 0) AND "totalPrice" >= 0);

ALTER TABLE "search_results"
  ADD CONSTRAINT "search_results_match_score_range"
    CHECK ("matchScore" IS NULL OR ("matchScore" >= 0 AND "matchScore" <= 100));

ALTER TABLE "alerts"
  ADD CONSTRAINT "alerts_prices_non_negative"
    CHECK ("observedPrice" >= 0 AND ("thresholdPrice" IS NULL OR "thresholdPrice" >= 0));

-- A price rule must carry the value its type needs.
ALTER TABLE "price_rules"
  ADD CONSTRAINT "price_rules_threshold_positive"
    CHECK ("thresholdPrice" IS NULL OR "thresholdPrice" > 0),
  ADD CONSTRAINT "price_rules_percentage_range"
    CHECK ("percentage" IS NULL OR ("percentage" > 0 AND "percentage" <= 100)),
  ADD CONSTRAINT "price_rules_value_matches_type"
    CHECK (
      ("type" IN ('BELOW_THRESHOLD', 'EQUALS_THRESHOLD') AND "thresholdPrice" IS NOT NULL AND "percentage" IS NULL)
      OR ("type" = 'PERCENTAGE_DROP' AND "percentage" IS NOT NULL AND "thresholdPrice" IS NULL)
      OR ("type" IN ('NEW_LOWEST_PRICE', 'NEW_OFFER') AND "thresholdPrice" IS NULL AND "percentage" IS NULL)
    );

ALTER TABLE "user_settings"
  ADD CONSTRAINT "user_settings_product_limit_range" CHECK ("productLimit" BETWEEN 1 AND 1000),
  ADD CONSTRAINT "user_settings_daily_check_time" CHECK ("dailyCheckTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

ALTER TABLE "tracked_products"
  ADD CONSTRAINT "tracked_products_countries_not_empty" CHECK (cardinality("countries") >= 1);

-- =====================================================================
-- Active product limit, enforced in the database (defence in depth).
-- The API checks first for a friendly error; this trigger guarantees the
-- limit even under concurrent requests or other writers (MCP, scripts).
-- A per-user transaction advisory lock serialises concurrent inserts.
-- =====================================================================
CREATE OR REPLACE FUNCTION enforce_active_product_limit() RETURNS trigger AS $$
DECLARE
  max_active integer;
  active_count integer;
BEGIN
  IF NEW."active" IS NOT TRUE THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."active" IS TRUE AND OLD."userId" = NEW."userId" THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('tracked_products_limit:' || NEW."userId"::text));

  SELECT COALESCE(
           (SELECT "productLimit" FROM "user_settings" WHERE "userId" = NEW."userId"),
           25)
    INTO max_active;

  SELECT count(*) INTO active_count
    FROM "tracked_products"
   WHERE "userId" = NEW."userId" AND "active" IS TRUE AND "id" <> NEW."id";

  IF active_count >= max_active THEN
    RAISE EXCEPTION 'PRODUCT_LIMIT_EXCEEDED: user % already has % active products (limit %)',
      NEW."userId", active_count, max_active
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "tracked_products_active_limit"
  BEFORE INSERT OR UPDATE OF "active", "userId" ON "tracked_products"
  FOR EACH ROW EXECUTE FUNCTION enforce_active_product_limit();
