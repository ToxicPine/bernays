// packages/commandline/src/config.ts
// Environment configuration

import { AgentId } from "@bernays/server/core";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const loadAgentId = (): string | null => {
  const projectRoot = join(import.meta.dirname!, "..");
  const bernaysFile = join(projectRoot, ".bernays");

  try {
    const content = readFileSync(bernaysFile, "utf8");
    return content.trim();
  } catch {
    return Bun.env.BERNAYS_AGENT_ID ?? null;
  }
};

const agentId = loadAgentId();

if (!agentId) {
  throw new Error("BERNAYS_AGENT_ID is required");
}

export const config = {
  browserbaseApiKey: Bun.env.BROWSERBASE_API_KEY!,
  browserbaseContextId: Bun.env.BROWSERBASE_CONTEXT_ID!,
  databaseUrl: Bun.env.DATABASE_URL!,
  accountId: Bun.env.ACCOUNT_ID ?? "demo-account",
  agentId: AgentId(agentId),
  runSockpuppet: Bun.env.RUN_SOCKPUPPET === "1",
} as const;
