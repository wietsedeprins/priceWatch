/**
 * robots.txt handling (RFC 9309).
 * - Groups match our product token (e.g. "PriceWatchBot") or "*".
 * - The longest matching Allow/Disallow rule wins; Allow wins ties.
 * - "*" wildcards and "$" end anchors are supported.
 * - 4xx (no robots.txt): everything allowed. 5xx or unreachable: everything disallowed.
 * - Crawl-delay (non-standard) is honoured as a minimum interval per host.
 */
export interface RobotsRules {
  rules: { allow: boolean; pattern: string }[];
  crawlDelayMs?: number;
  /** "ALLOW_ALL" when robots.txt is absent, "DISALLOW_ALL" when it could not be fetched. */
  mode: "RULES" | "ALLOW_ALL" | "DISALLOW_ALL";
}

export function parseRobotsTxt(text: string, userAgentToken: string): RobotsRules {
  const token = userAgentToken.toLowerCase();
  type Group = {
    agents: string[];
    rules: { allow: boolean; pattern: string }[];
    crawlDelay?: number;
  };
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (value === "" && key === "disallow") continue; // "Disallow:" = allow all
      current.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }

  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && token.startsWith(a)));
  const chosen = specific.length > 0 ? specific : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const delays = chosen.map((g) => g.crawlDelay).filter((d): d is number => d !== undefined);
  const result: RobotsRules = { rules, mode: "RULES" };
  if (delays.length > 0) result.crawlDelayMs = Math.min(Math.max(...delays), 60) * 1000;
  return result;
}

function patternToRegExp(pattern: string): RegExp {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

export function isPathAllowed(rules: RobotsRules, pathWithQuery: string): boolean {
  if (rules.mode === "ALLOW_ALL") return true;
  if (rules.mode === "DISALLOW_ALL") return false;
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of rules.rules) {
    if (!patternToRegExp(rule.pattern).test(pathWithQuery)) continue;
    const length = rule.pattern.length;
    if (!best || length > best.length || (length === best.length && rule.allow)) {
      best = { allow: rule.allow, length };
    }
  }
  return best ? best.allow : true;
}

export type RobotsFetcher = (robotsUrl: string) => Promise<{ status: number; body: string }>;

export interface RobotsPolicyOptions {
  userAgentToken: string;
  fetchRobots: RobotsFetcher;
  cacheTtlMs?: number;
  now?: () => number;
}

/** Cached robots.txt policy per origin. */
export class RobotsPolicy {
  private readonly cache = new Map<string, { rules: RobotsRules; expires: number }>();
  private readonly ttl: number;
  private readonly now: () => number;

  constructor(private readonly options: RobotsPolicyOptions) {
    this.ttl = options.cacheTtlMs ?? 24 * 60 * 60 * 1000;
    this.now = options.now ?? Date.now;
  }

  async rulesFor(url: URL): Promise<RobotsRules> {
    const origin = url.origin;
    const cached = this.cache.get(origin);
    if (cached && cached.expires > this.now()) return cached.rules;
    let rules: RobotsRules;
    try {
      const res = await this.options.fetchRobots(`${origin}/robots.txt`);
      if (res.status >= 200 && res.status < 300)
        rules = parseRobotsTxt(res.body, this.options.userAgentToken);
      else if (res.status >= 400 && res.status < 500 && res.status !== 429)
        rules = { rules: [], mode: "ALLOW_ALL" };
      else rules = { rules: [], mode: "DISALLOW_ALL" };
    } catch {
      rules = { rules: [], mode: "DISALLOW_ALL" };
    }
    // Unreachable robots.txt is retried sooner than a successful one.
    const ttl = rules.mode === "DISALLOW_ALL" ? Math.min(this.ttl, 60 * 60 * 1000) : this.ttl;
    this.cache.set(origin, { rules, expires: this.now() + ttl });
    return rules;
  }

  async isAllowed(url: URL): Promise<boolean> {
    return isPathAllowed(await this.rulesFor(url), `${url.pathname}${url.search}`);
  }
}
