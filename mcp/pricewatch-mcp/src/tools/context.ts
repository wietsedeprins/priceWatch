import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { normalizeMoney, SUPPORTED_COUNTRIES } from "@pricewatch/shared";
import { z } from "zod";
import { PriceWatchApiError, type ApiClient } from "../services/api-client.js";

/** Structured log of important mutations (the API writes the authoritative audit row). */
export type MutationLogger = (entry: {
  tool: string;
  target?: string;
  result: "ok" | "error";
}) => void;

export interface ToolContext {
  api: ApiClient;
  logMutation: MutationLogger;
}

// ---------------------------------------------------------------- shared input schemas

export const productId = z.uuid().describe("Id van het gevolgde product (uit list_products)");
export const country = z.enum(SUPPORTED_COUNTRIES).describe("Land: BE, NL, DE of FR");
export const countries = z.array(country).min(1).max(4);
/** Money: "129.99", "129,99" or 129.99; never more than 2 decimals. */
export const money = z
  .union([z.string().max(16), z.number().positive().max(1e9)])
  .refine((v) => normalizeMoney(v) !== null && normalizeMoney(v) !== "0.00", {
    message: "Ongeldig bedrag (positief, max. 2 decimalen)",
  })
  .describe('Bedrag in EUR, bv. "129.99"');

export const toMoney = (v: string | number): string => normalizeMoney(v) as string;

// ---------------------------------------------------------------- results

const MAX_TEXT = 60_000;

export function ok(data: unknown, summary?: string): CallToolResult {
  let text = JSON.stringify(data, null, 2);
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n… (ingekort)`;
  return { content: [{ type: "text", text: summary ? `${summary}\n\n${text}` : text }] };
}

export function fail(err: unknown): CallToolResult {
  let message: string;
  if (err instanceof PriceWatchApiError) {
    message =
      err.status === 401
        ? "Niet geautoriseerd: ongeldige of ingetrokken API-sleutel."
        : err.status === 403
          ? `Geen toegang: ${err.message}`
          : err.message;
  } else if (err instanceof Error && err.name === "TimeoutError") {
    message = "PriceWatch API reageert niet (time-out).";
  } else {
    message = `PriceWatch API niet bereikbaar: ${err instanceof Error ? err.message : "onbekende fout"}`;
  }
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Run a read tool: API errors become tool errors (never thrown to the client). */
export async function read(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return fail(err);
  }
}

/** Run a mutation tool and log it (tool, target, outcome; never secrets or payloads). */
export async function mutate(
  ctx: ToolContext,
  tool: string,
  target: string | undefined,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    const result = await fn();
    ctx.logMutation({ tool, ...(target ? { target } : {}), result: "ok" });
    return result;
  } catch (err) {
    ctx.logMutation({ tool, ...(target ? { target } : {}), result: "error" });
    return fail(err);
  }
}
