// packages/commandline/src/runtime.ts
// Runtime setup and layer composition

import { Effect, Layer } from "effect";
import {
  BrowserPool,
  makeBrowserbaseBackend,
} from "@bernays/server/browsers";
import {
  Briefing,
  type Journal,
  makeBriefingLayer,
  makeJournalLayer,
  makePlatformLayer,
} from "@bernays/server/runtime";
import {
  type LinkedInAccount,
  LinkedInPlatform,
  linkedInPlatform,
  makeLinkedInActions,
  makeLinkedInSync,
} from "@bernays/plugins/linkedin";
import type { ConfigStoreService } from "@bernays/server/store";
import { config } from "./config.ts";

/** The worker owns its pool and releases its session when the run ends. */
export const createBrowserLayer = (
  configStore: ConfigStoreService,
  account: LinkedInAccount,
) =>
  Layer.effect(BrowserPool, Effect.gen(function* () {
    const pool = makeBrowserbaseBackend(config.browserbaseApiKey, configStore);
    const binding = account.browserBindings[0];
    if (binding) {
      yield* Effect.acquireRelease(
        pool.launch(binding.configId),
        () => pool.stop(binding.configId).pipe(Effect.orDie),
      );
    }
    return pool;
  }));

export const runWithSockpuppet = <A, E>(
  sockpuppet: Effect.Effect<A, E, LinkedInPlatform | Journal | Briefing>,
  account: LinkedInAccount,
) =>
  Effect.provide(sockpuppet, Layer.mergeAll(
    makePlatformLayer(LinkedInPlatform, {
      platform: linkedInPlatform,
      account,
      actions: makeLinkedInActions,
      sync: makeLinkedInSync,
    }),
    makeJournalLayer(account.id),
    makeBriefingLayer(config.agentId),
  ));
