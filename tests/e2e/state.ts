import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Written by stack.sh: the seeded account and MCP key of the E2E stack (never committed). */
export interface E2EState {
  email: string;
  password: string;
  mcpKey: string;
  trackedProductId: string;
}

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), ".state.json");

export function loadState(): E2EState {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as E2EState;
  } catch {
    throw new Error(
      "tests/e2e/.state.json missing: start the stack with `bash tests/e2e/stack.sh up`",
    );
  }
}
