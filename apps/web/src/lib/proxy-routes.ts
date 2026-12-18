/**
 * API calls the browser may make through the generic BFF proxy (`/api/pw/...`).
 * Everything else is refused: the proxy is not an open relay to the internal API.
 */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const RULES: Array<[method: string, pattern: RegExp]> = [
  ["POST", /^products$/],
  ["PATCH", new RegExp(`^products/${UUID}$`)],
  ["DELETE", new RegExp(`^products/${UUID}$`)],
  ["POST", new RegExp(`^products/${UUID}/threshold$`)],
  ["POST", new RegExp(`^products/${UUID}/check$`)],
  ["GET", new RegExp(`^products/${UUID}/price-series$`)],
  ["POST", /^checks$/],
  ["POST", new RegExp(`^alerts/${UUID}/resolve$`)],
  ["PATCH", /^settings$/],
  ["POST", /^notifications\/channels$/],
  ["PATCH", new RegExp(`^notifications/channels/${UUID}$`)],
  ["DELETE", new RegExp(`^notifications/channels/${UUID}$`)],
  ["PATCH", new RegExp(`^search-sources/${UUID}$`)],
];

export function isAllowedProxyCall(method: string, path: string): boolean {
  return RULES.some(([m, re]) => m === method && re.test(path));
}

/** Only these query parameters are passed on (chart filters). */
export const PROXY_QUERY_PARAMS = ["days", "country"] as const;
