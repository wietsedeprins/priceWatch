import {
  notificationJobSchema,
  type Logger,
  type NotificationJobPayload,
} from "@pricewatch/shared";
import { UnrecoverableError, type Job } from "bullmq";
import type { DeliverySummary } from "./deliver.js";

/** Payload of a notification job: one outbox event. */
export { notificationJobSchema };
export type NotificationJobData = NotificationJobPayload;

export interface NotificationProcessorDeps {
  deliver: (outboxEventId: string, opts: { finalAttempt: boolean }) => Promise<DeliverySummary>;
}

type ProcessorJob = Pick<Job, "id" | "name" | "data"> & {
  attemptsMade?: number;
  opts?: { attempts?: number };
};

/**
 * Notification job processor: delivers one outbox event. Failed deliveries throw so BullMQ
 * retries with backoff; on the last attempt the remaining failures are recorded instead.
 */
export function createNotificationProcessor(logger: Logger, deps: NotificationProcessorDeps) {
  return async (job: ProcessorJob): Promise<DeliverySummary> => {
    const parsed = notificationJobSchema.safeParse(job.data);
    if (!parsed.success) throw new UnrecoverableError("Invalid notification job payload");
    const attempts = job.opts?.attempts ?? 1;
    const finalAttempt = (job.attemptsMade ?? 0) + 1 >= attempts;
    logger.info(
      { jobId: job.id, outboxEventId: parsed.data.outboxEventId, finalAttempt },
      "Notification job received",
    );
    return deps.deliver(parsed.data.outboxEventId, { finalAttempt });
  };
}
