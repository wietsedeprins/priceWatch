import type { Logger } from "@pricewatch/shared";
import type { Job } from "bullmq";
import { z } from "zod";

/** Payload of a price-check job. Only "manual"/"daily" triggers exist; logic follows in Sprint 2/3. */
export const priceCheckJobSchema = z.object({
  trigger: z.enum(["daily", "manual"]),
  trackedProductId: z.uuid().optional(),
  requestedAt: z.iso.datetime(),
});
export type PriceCheckJobData = z.infer<typeof priceCheckJobSchema>;

export interface PriceCheckResult {
  status: "skipped";
  reason: string;
}

/**
 * Sprint 0 placeholder processor: validates the payload and acknowledges the job.
 * Discovery (Sprint 2) and the price engine (Sprint 3) plug in here.
 */
export function createPriceCheckProcessor(logger: Logger) {
  return async (job: Pick<Job, "id" | "name" | "data">): Promise<PriceCheckResult> => {
    const data = priceCheckJobSchema.parse(job.data);
    logger.info({ jobId: job.id, trigger: data.trigger }, "Price check job received");
    return { status: "skipped", reason: "Price engine not implemented yet (Sprint 3)" };
  };
}
