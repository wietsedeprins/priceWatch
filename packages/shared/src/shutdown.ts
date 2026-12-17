import type { Logger } from "pino";

/** Register SIGINT/SIGTERM handlers that run cleanup once and then exit. */
export function onShutdown(logger: Logger, cleanup: () => Promise<void>, timeoutMs = 10_000): void {
  let shuttingDown = false;
  const handler = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down");
    const force = setTimeout(() => {
      logger.error("Graceful shutdown timed out, forcing exit");
      process.exit(1);
    }, timeoutMs);
    force.unref();
    cleanup().then(
      () => process.exit(0),
      (err: unknown) => {
        logger.error({ err }, "Error during shutdown");
        process.exit(1);
      },
    );
  };
  process.once("SIGINT", handler);
  process.once("SIGTERM", handler);
}
