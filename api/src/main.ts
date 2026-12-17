// api/src/main.ts
// Entry point — initialize context and start Bun.serve

import { createServerContext } from "./context.ts";
import { createApp } from "./server.ts";

// =============================================================================
// Main
// =============================================================================

const databaseUrl = Bun.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL Is Required");
  process.exit(1);
}

const port = parseInt(Bun.env.PORT ?? "8080", 10);

console.log("Initializing Server Context...");
const ctx = await createServerContext({ databaseUrl });

const app = createApp(ctx);

console.log(`Listening On http://0.0.0.0:${port}`);
Bun.serve({ port, hostname: "0.0.0.0", fetch: app.fetch });
