-- AlterTable
ALTER TABLE "price_observations" ADD COLUMN     "extraCosts" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "searchRunId" UUID;

-- AlterTable
ALTER TABLE "product_offers" ADD COLUMN     "extraCosts" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "extractionMethod" "SourceType",
ADD COLUMN     "gtin" TEXT,
ADD COLUMN     "title" TEXT;

-- AlterTable
ALTER TABLE "search_runs" ADD COLUMN     "runKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "price_observations_offerId_searchRunId_key" ON "price_observations"("offerId", "searchRunId");

-- CreateIndex
CREATE UNIQUE INDEX "search_runs_runKey_key" ON "search_runs"("runKey");

-- AddForeignKey
ALTER TABLE "price_observations" ADD CONSTRAINT "price_observations_searchRunId_fkey" FOREIGN KEY ("searchRunId") REFERENCES "search_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- =====================================================================
-- Hand-written: price integrity (Sprint 2).
-- totalPrice is always productPrice + shipping + mandatory extra costs.
-- Unknown shipping (NULL) is never counted as 0 for alerts; the total then
-- holds the known part only and the offer is not alert-eligible.
-- =====================================================================
ALTER TABLE "product_offers"
  ADD CONSTRAINT "product_offers_extra_costs_non_negative" CHECK ("extraCosts" >= 0),
  ADD CONSTRAINT "product_offers_total_consistent"
    CHECK ("totalPrice" = "productPrice" + COALESCE("shippingCost", 0) + "extraCosts");

ALTER TABLE "price_observations"
  ADD CONSTRAINT "price_observations_extra_costs_non_negative" CHECK ("extraCosts" >= 0),
  ADD CONSTRAINT "price_observations_total_consistent"
    CHECK ("totalPrice" = "productPrice" + COALESCE("shippingCost", 0) + "extraCosts");
