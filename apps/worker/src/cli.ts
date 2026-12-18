/**
 * Discovery admin CLI.
 *
 *   pnpm --filter @pricewatch/worker cli discover <trackedProductId> [--dry-run]
 *   pnpm --filter @pricewatch/worker cli feed:add <name> <https-url> <retailer name> <BE|NL|DE|FR> [shipCost] [freeFrom]
 *   pnpm --filter @pricewatch/worker cli feed:list
 *   pnpm --filter @pricewatch/worker cli feed:disable <name>
 *   pnpm --filter @pricewatch/worker cli shipping:set <domain> <cost> [freeFrom]
 *   pnpm --filter @pricewatch/worker cli shipping:list
 *   pnpm --filter @pricewatch/worker cli check <trackedProductId>     (discovery + alert rules, stored)
 *   pnpm --filter @pricewatch/worker cli schedulers:sync
 *   pnpm --filter @pricewatch/worker cli schedulers:list
 *   pnpm --filter @pricewatch/worker cli retention              (delete data past its retention)
 *   pnpm --filter @pricewatch/worker cli outbox:reconcile       (re-queue lost notification jobs)
 *
 * In Docker: docker compose exec worker node dist/cli.js <command> ...
 */
import { randomUUID } from "node:crypto";
import { createDiscovery, feedConfigSchema } from "@pricewatch/discovery";
import { createPrismaClient, type Prisma } from "@pricewatch/database";
import { createLogger, createRedisConnection, QUEUE_NAMES } from "@pricewatch/shared";
import { Queue } from "bullmq";
import { runPriceCheck } from "./price-check/check.js";
import { ensureMaintenanceSchedulers, syncDailySchedulers } from "./price-check/schedule.js";
import { reconcileOutbox } from "./price-check/outbox.js";
import { runRetention } from "./maintenance/retention.js";
import {
  loadDiscoveryRequest,
  loadFeedSources,
  loadShippingProfiles,
  runDiscoveryForTrackedProduct,
  SHIPPING_PROFILES_KEY,
} from "./discovery/run-discovery.js";
import { loadWorkerEnv, retentionPolicy } from "./env.js";

const env = loadWorkerEnv();
const logger = createLogger({
  service: "worker-cli",
  level: env.LOG_LEVEL,
  pretty: env.LOG_PRETTY,
  stderr: true,
});
const prisma = createPrismaClient({ databaseUrl: env.DATABASE_URL, poolMax: 2 });

function usage(): never {
  process.stderr.write(
    "Usage: cli <discover <trackedProductId> [--dry-run] | feed:add <name> <url> <retailer> <country> [shipCost] [freeFrom] | feed:list | feed:disable <name> | shipping:set <domain> <cost> [freeFrom] | shipping:list | check <trackedProductId> | schedulers:sync | schedulers:list | retention | outbox:reconcile>\n",
  );
  process.exit(2);
}

const out = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "discover": {
      const [id] = args;
      if (!id) usage();
      const dryRun = args.includes("--dry-run");
      const redis = createRedisConnection(env.REDIS_URL);
      const runtime = createDiscovery({
        env,
        redis,
        feeds: await loadFeedSources(prisma, logger),
        shippingProfiles: await loadShippingProfiles(prisma, logger),
        logger,
      });
      try {
        if (dryRun) {
          // Same discovery, nothing stored: print the evaluated results.
          const loaded = await loadDiscoveryRequest(prisma, id);
          if (!loaded) throw new Error("Tracked product missing or inactive");
          const report = await runtime.service.discover(loaded.request);
          out({
            status: report.status,
            runs: report.runs.map((r) => ({
              provider: r.provider,
              country: r.country,
              status: r.status,
              error: r.error,
              warnings: r.warnings,
              results: r.results.map((x) => ({
                url: x.url,
                accepted: x.accepted,
                verified: x.verified,
                score: x.match?.score,
                reason: x.rejectionReason,
                price: x.price,
                notes: x.notes,
              })),
            })),
          });
        } else {
          out(
            await runDiscoveryForTrackedProduct({
              prisma,
              discovery: runtime.service,
              logger,
              trackedProductId: id,
              jobKey: `cli:${randomUUID()}`,
            }),
          );
        }
      } finally {
        await runtime.close();
        await redis.quit();
      }
      return;
    }
    case "feed:add": {
      const [name, url, retailerName, country, cost, freeFrom] = args;
      if (!name || !url || !retailerName || !country) usage();
      const config = feedConfigSchema.parse({
        url,
        retailerName,
        country,
        ...(cost ? { shippingToBelgium: { cost, ...(freeFrom ? { freeFrom } : {}) } } : {}),
      });
      const source = await prisma.searchSource.upsert({
        where: { name },
        create: {
          name,
          type: "PRODUCT_FEED",
          baseUrl: url,
          country: config.country,
          config,
          enabled: true,
        },
        update: {
          type: "PRODUCT_FEED",
          baseUrl: url,
          country: config.country,
          config,
          enabled: true,
        },
      });
      out({ id: source.id, name: source.name, enabled: source.enabled });
      return;
    }
    case "feed:list": {
      out(
        await prisma.searchSource.findMany({
          where: { type: "PRODUCT_FEED" },
          select: { name: true, enabled: true, country: true, baseUrl: true, config: true },
        }),
      );
      return;
    }
    case "feed:disable": {
      const [name] = args;
      if (!name) usage();
      await prisma.searchSource.update({ where: { name }, data: { enabled: false } });
      out({ name, enabled: false });
      return;
    }
    case "shipping:set": {
      const [domain, cost, freeFrom] = args;
      if (!domain || !cost) usage();
      const current = await loadShippingProfiles(prisma, logger);
      current[domain.toLowerCase()] = freeFrom ? { cost, freeFrom } : { cost };
      await prisma.systemSetting.upsert({
        where: { key: SHIPPING_PROFILES_KEY },
        create: { key: SHIPPING_PROFILES_KEY, value: current as unknown as Prisma.InputJsonValue },
        update: { value: current as unknown as Prisma.InputJsonValue },
      });
      // Validate by reading back through the schema.
      out(await loadShippingProfiles(prisma, logger));
      return;
    }
    case "shipping:list": {
      out(await loadShippingProfiles(prisma, logger));
      return;
    }
    case "check": {
      // A full manual price check outside the queue: discovery, storage and alert rules.
      const [id] = args;
      if (!id) usage();
      const redis = createRedisConnection(env.REDIS_URL);
      const runtime = createDiscovery({
        env,
        redis,
        feeds: await loadFeedSources(prisma, logger),
        shippingProfiles: await loadShippingProfiles(prisma, logger),
        logger,
      });
      try {
        out(
          await runPriceCheck(
            {
              prisma,
              logger,
              discover: (p) =>
                runDiscoveryForTrackedProduct({ prisma, discovery: runtime.service, logger, ...p }),
            },
            { trackedProductId: id, checkKey: `cli_${randomUUID()}`, trigger: "manual" },
          ),
        );
      } finally {
        await runtime.close();
        await redis.quit();
      }
      return;
    }
    case "schedulers:sync":
    case "schedulers:list": {
      const redis = createRedisConnection(env.REDIS_URL);
      const queue = new Queue(QUEUE_NAMES.priceCheck, { connection: redis });
      try {
        if (command === "schedulers:sync") {
          out({
            maintenance: await ensureMaintenanceSchedulers(queue, logger),
            daily: await syncDailySchedulers(prisma, queue, logger),
          });
        } else
          out(
            (await queue.getJobSchedulers(0, -1, true)).map((s) => ({
              id: s.key,
              name: s.name,
              pattern: s.pattern ?? null,
              every: s.every ?? null,
              tz: s.tz ?? null,
              next: s.next ? new Date(s.next).toISOString() : null,
            })),
          );
      } finally {
        await queue.close();
        await redis.quit();
      }
      return;
    }
    case "retention":
      out(await runRetention(prisma, logger, retentionPolicy(env)));
      return;
    case "outbox:reconcile": {
      const redis = createRedisConnection(env.REDIS_URL);
      const queue = new Queue(QUEUE_NAMES.notifications, { connection: redis });
      try {
        out(await reconcileOutbox(prisma, queue, logger));
      } finally {
        await queue.close();
        await redis.quit();
      }
      return;
    }
    default:
      usage();
  }
}

main()
  .catch((err: unknown) => {
    logger.error({ err }, "CLI command failed");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
