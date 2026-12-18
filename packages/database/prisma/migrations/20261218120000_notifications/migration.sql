-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('PRICE_ALERT', 'DAILY_REPORT', 'SYSTEM_ERROR', 'TEST');

-- DropIndex
DROP INDEX "notification_logs_alertId_channelId_key";

-- AlterTable
ALTER TABLE "notification_logs" ADD COLUMN     "claimedAt" TIMESTAMPTZ(3),
ADD COLUMN     "deliveryKey" TEXT,
ADD COLUMN     "kind" "NotificationKind" NOT NULL DEFAULT 'PRICE_ALERT',
ADD COLUMN     "lastAttemptAt" TIMESTAMPTZ(3),
ADD COLUMN     "outboxEventId" UUID,
ADD COLUMN     "pushSubscriptionId" UUID,
ALTER COLUMN "alertId" DROP NOT NULL;

-- Existing deliveries (Sprint 1 schema) get a unique legacy key.
UPDATE "notification_logs" SET "deliveryKey" = 'legacy_' || "id" WHERE "deliveryKey" IS NULL;
ALTER TABLE "notification_logs" ALTER COLUMN "deliveryKey" SET NOT NULL;

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "dedupeKey" TEXT;

-- AlterTable
ALTER TABLE "push_subscriptions" ADD COLUMN     "failureCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastSuccessAt" TIMESTAMPTZ(3),
ADD COLUMN     "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "userAgent" TEXT;

-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN     "dailyReport" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "notification_logs_deliveryKey_key" ON "notification_logs"("deliveryKey");

-- CreateIndex
CREATE INDEX "notification_logs_alertId_idx" ON "notification_logs"("alertId");

-- CreateIndex
CREATE INDEX "notification_logs_channelId_createdAt_idx" ON "notification_logs"("channelId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_dedupeKey_key" ON "outbox_events"("dedupeKey");

-- AddForeignKey
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_pushSubscriptionId_fkey" FOREIGN KEY ("pushSubscriptionId") REFERENCES "push_subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------------------------------------------------------------- hand-written (Sprint 4)

ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_attempts_check"
  CHECK ("attempts" >= 0);
-- A price-alert delivery always belongs to an alert (other kinds have none).
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_alert_kind_check"
  CHECK ("kind" <> 'PRICE_ALERT' OR "alertId" IS NOT NULL OR "status" <> 'PENDING');
-- A sent delivery has a send time.
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_sent_check"
  CHECK ("status" <> 'SENT' OR "sentAt" IS NOT NULL);
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_failure_count_check"
  CHECK ("failureCount" >= 0);
