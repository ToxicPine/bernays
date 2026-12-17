// brief/main.ts
// Entry point — initialize context and start serving

import { AgentId } from "@bernays/server/core";
import { createServerContext } from "./context.ts";
import { createApp } from "./server.ts";

const databaseUrl = Bun.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const PORT = parseInt(Bun.env.PORT ?? "8081", 10);
const SELF = AgentId(Bun.env.BRIEF_AGENT_ID ?? "user");

const ctx = await createServerContext({ databaseUrl, self: SELF });
const app = createApp(ctx);

console.log(`bernays-brief listening on :${PORT}`);
Bun.serve({ port: PORT, fetch: app.fetch });
