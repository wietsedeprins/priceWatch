-- CreateEnum
CREATE TYPE "CheckTrigger" AS ENUM ('DAILY', 'MANUAL');

-- AlterTable
ALTER TABLE "price_observations" ADD COLUMN     "alertEligible" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "search_runs" ADD COLUMN     "priceCheckId" UUID;

-- CreateTable
CREATE TABLE "price_checks" (
    "id" UUID NOT NULL,
    "trackedProductId" UUID NOT NULL,
    "checkKey" TEXT NOT NULL,
    "trigger" "CheckTrigger" NOT NULL,
    "status" "SearchStatus" NOT NULL DEFAULT 'RUNNING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "offersFound" INTEGER NOT NULL DEFAULT 0,
    "offersEligible" INTEGER NOT NULL DEFAULT 0,
    "bestOfferId" UUID,
    "bestTotalPrice" DECIMAL(12,2),
    "previousBestPrice" DECIMAL(12,2),
    "historicalLow" DECIMAL(12,2),
    "changePercent" DECIMAL(10,2),
    "alertsCreated" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "price_checks_checkKey_key" ON "price_checks"("checkKey");

-- CreateIndex
CREATE INDEX "price_checks_trackedProductId_createdAt_idx" ON "price_checks"("trackedProductId", "createdAt");

-- CreateIndex
CREATE INDEX "price_checks_status_startedAt_idx" ON "price_checks"("status", "startedAt");

-- CreateIndex
CREATE INDEX "search_runs_priceCheckId_idx" ON "search_runs"("priceCheckId");

-- AddForeignKey
ALTER TABLE "search_runs" ADD CONSTRAINT "search_runs_priceCheckId_fkey" FOREIGN KEY ("priceCheckId") REFERENCES "price_checks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_checks" ADD CONSTRAINT "price_checks_trackedProductId_fkey" FOREIGN KEY ("trackedProductId") REFERENCES "tracked_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------- hand-written (Sprint 3)

-- Counters of a price check are never negative.
ALTER TABLE "price_checks" ADD CONSTRAINT "price_checks_counters_check"
  CHECK ("attempts" >= 1 AND "offersFound" >= 0 AND "offersEligible" >= 0
         AND "offersEligible" <= "offersFound" AND "alertsCreated" >= 0);

-- An eligible observation always has a known shipping cost (unknown shipping never alerts).
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_eligible_shipping_check"
  CHECK (NOT "alertEligible" OR "shippingCost" IS NOT NULL);

-- The outbox relay only scans unprocessed events.
CREATE INDEX "outbox_events_unprocessed_idx" ON "outbox_events" ("createdAt")
  WHERE "processedAt" IS NULL;
