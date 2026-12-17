// packages/commandline/src/runtime.ts
// Runtime setup and layer composition

import { Effect, Layer } from "effect";
import { makeBrowserbaseBackend } from "@bernays/server/browsers";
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
import { workerBrowserLayer } from "./browser-layer.ts";

export const createBrowserLayer = (configStore: ConfigStoreService) =>
  workerBrowserLayer(() => makeBrowserbaseBackend(config.browserbaseApiKey, configStore));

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
