import type { Logger } from "@pricewatch/shared";
import type { Job } from "bullmq";
import { z } from "zod";
import type { DiscoveryJobResult } from "./discovery/run-discovery.js";

/** Payload of a price-check job. */
export const priceCheckJobSchema = z.object({
  trigger: z.enum(["daily", "manual"]),
  trackedProductId: z.uuid().optional(),
  requestedAt: z.iso.datetime(),
});
export type PriceCheckJobData = z.infer<typeof priceCheckJobSchema>;

export type PriceCheckResult =
  { status: "skipped"; reason: string } | { status: "completed"; discovery: DiscoveryJobResult };

export interface PriceCheckDeps {
  /** Discovery + persistence for one tracked product (Sprint 2). */
  discover?: (trackedProductId: string, jobKey: string) => Promise<DiscoveryJobResult | null>;
}

/**
 * Price-check job: for a tracked product, discover and store its offers.
 * The job id is the idempotency key, so a retried job never stores results twice.
 * Fan-out of the daily run and threshold evaluation follow in Sprint 3.
 */
export function createPriceCheckProcessor(logger: Logger, deps: PriceCheckDeps = {}) {
  return async (job: Pick<Job, "id" | "name" | "data">): Promise<PriceCheckResult> => {
    const data = priceCheckJobSchema.parse(job.data);
    logger.info(
      { jobId: job.id, trigger: data.trigger, trackedProductId: data.trackedProductId },
      "Price check job received",
    );
    if (!data.trackedProductId) {
      return { status: "skipped", reason: "Daily fan-out is implemented in Sprint 3" };
    }
    if (!deps.discover) return { status: "skipped", reason: "Discovery not configured" };
    const jobKey = `job:${job.id ?? `${data.trackedProductId}:${data.requestedAt}`}`;
    const result = await deps.discover(data.trackedProductId, jobKey);
    if (!result) return { status: "skipped", reason: "Tracked product missing or inactive" };
    return { status: "completed", discovery: result };
  };
}
