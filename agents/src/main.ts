// packages/commandline/src/main.ts
// Entry point

import { Effect, Layer } from "effect";
import { config } from "./config.ts";
import { tty } from "./logger.ts";
import { initializeStores } from "./stores.ts";
import { createBrowserLayer, runWithSockpuppet } from "./runtime.ts";
import { Journal } from "@bernays/server/runtime";
import { LinkedInPlatform, linkedInPlatform } from "@bernays/plugins/linkedin";

export const sockpuppet = Effect.gen(function* () {
  const platform = yield* LinkedInPlatform;
  const journal = yield* Journal;

  const inbox = yield* platform.inbox;
  const threads = Object.keys(inbox.byThreadId);

  yield* Effect.log(`Found ${threads.length} Threads`);

  yield* Effect.sleep("1 second");

  yield* journal.record({
    kind: "checked_inbox",
    threadCount: threads.length,
  });

  yield* Effect.log("Done!");
});

async function main() {
  tty.info("BERNAYS\n");

  const { configStore, eventStoreLayer, account } = await initializeStores();

  if (config.runSockpuppet) {
    const deployment = Layer.merge(
      linkedInPlatform.stateLayer,
      createBrowserLayer(configStore, account),
    ).pipe(Layer.provideMerge(eventStoreLayer));
    const program = runWithSockpuppet(sockpuppet, account);
    await Effect.runPromise(Effect.provide(program, deployment));
  }

  tty.info("Done!");
}

if (import.meta.main) {
  main().catch((err) => {
    if (err instanceof Error && err.name === "Interrupted") {
      tty.info("Interrupted.");
      process.exit(0);
    }
    tty.error("Fatal:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
