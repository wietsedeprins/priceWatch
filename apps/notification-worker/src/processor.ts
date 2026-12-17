import type { Logger } from "@pricewatch/shared";
import type { Job } from "bullmq";
import { z } from "zod";

/** Payload of a notification job (delivery is implemented in Sprint 4). */
export const notificationJobSchema = z.object({
  outboxEventId: z.uuid(),
});
export type NotificationJobData = z.infer<typeof notificationJobSchema>;

export interface NotificationResult {
  status: "skipped";
  reason: string;
}

/** Sprint 0 placeholder processor: validates and acknowledges. */
export function createNotificationProcessor(logger: Logger) {
  return async (job: Pick<Job, "id" | "name" | "data">): Promise<NotificationResult> => {
    const data = notificationJobSchema.parse(job.data);
    logger.info({ jobId: job.id, outboxEventId: data.outboxEventId }, "Notification job received");
    return { status: "skipped", reason: "Notification delivery not implemented yet (Sprint 4)" };
  };
}
