export const SCOPES = ["read", "write", "admin"] as const;
export type Scope = (typeof SCOPES)[number];

/** Dashboard sessions act with the full rights of the user. */
export const SESSION_SCOPES: readonly Scope[] = SCOPES;

/** Default scopes for a new API key (e.g. the MCP server). */
export const DEFAULT_API_KEY_SCOPES: readonly Scope[] = ["read", "write"];

export function isScope(value: string): value is Scope {
  return (SCOPES as readonly string[]).includes(value);
}

export function hasScope(granted: readonly string[], required: Scope): boolean {
  return granted.includes(required);
}
