import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { mutate, ok, read, type ToolContext } from "./context.js";

export function registerSettingsTools(server: McpServer, ctx: ToolContext): void {
  const { api } = ctx;

  server.registerTool(
    "get_system_status",
    {
      title: "Systeemstatus",
      description:
        "PriceWatch system status: API, database and Redis health, queue, daily schedule, " +
        "checks and notifications of the last 24 hours.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => read(async () => ok(await api.request("/api/system/status"))),
  );

  server.registerTool(
    "update_notification_settings",
    {
      title: "Meldingen beheren",
      description:
        "Manage notifications: switch the daily e-mail report, add an e-mail address, enable or " +
        "disable a channel (ids from the result) and/or send a test notification. " +
        "Web Push devices are registered in the browser (PWA), not here. Without changes it lists the channels.",
      inputSchema: {
        dailyReport: z.boolean().optional(),
        addEmail: z.email().max(254).optional(),
        channels: z
          .array(z.object({ id: z.uuid(), enabled: z.boolean() }))
          .max(10)
          .optional(),
        sendTest: z.boolean().default(false),
      },
      annotations: { destructiveHint: false, idempotentHint: false },
    },
    async ({ dailyReport, addEmail, channels, sendTest }) => {
      const changes =
        dailyReport !== undefined || addEmail || (channels?.length ?? 0) > 0 || sendTest;
      if (!changes) {
        return read(async () => ok({ channels: await api.request("/api/notifications/channels") }));
      }
      return mutate(ctx, "update_notification_settings", undefined, async () => {
        const done: string[] = [];
        if (dailyReport !== undefined) {
          await api.request("/api/settings", { method: "PATCH", body: { dailyReport } });
          done.push(`dagrapport ${dailyReport ? "aan" : "uit"}`);
        }
        if (addEmail) {
          await api.request("/api/notifications/channels", {
            method: "POST",
            body: { type: "EMAIL", destination: addEmail },
          });
          done.push("e-mailadres toegevoegd");
        }
        for (const c of channels ?? []) {
          await api.request(`/api/notifications/channels/${c.id}`, {
            method: "PATCH",
            body: { enabled: c.enabled },
          });
          done.push(`kanaal ${c.enabled ? "aan" : "uit"}`);
        }
        let test: unknown;
        if (sendTest) {
          test = await api.request("/api/notifications/test", { method: "POST", body: {} });
          done.push("testmelding");
        }
        const [settings, list] = await Promise.all([
          api.request<{ dailyReport: boolean }>("/api/settings"),
          api.request("/api/notifications/channels"),
        ]);
        return ok(
          { dailyReport: settings.dailyReport, channels: list, ...(test ? { test } : {}) },
          `Bijgewerkt: ${done.join(", ")}`,
        );
      });
    },
  );
}
