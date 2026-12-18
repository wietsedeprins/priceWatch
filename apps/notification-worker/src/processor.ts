import {
  notificationJobSchema,
  type Logger,
  type NotificationJobPayload,
} from "@pricewatch/shared";
import type { Job } from "bullmq";

/** Payload of a notification job (delivery is implemented in Sprint 4). */
export { notificationJobSchema };
export type NotificationJobData = NotificationJobPayload;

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
