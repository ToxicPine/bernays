export {
  Journal,
  JournalError,
  type JournalEntry,
  type JournalEntryInput,
  type JournalService,
} from "./sockpuppet/services.ts";
export { makeJournalLayer } from "./sockpuppet/journal-runtime.ts";
export { makeJournalScope } from "$/core/scope.ts";
export { Briefing, type BriefingService, makeBriefingLayer } from "$/briefing/service.ts";
export {
  makePlatformLayer,
  type PlatformDependencies,
} from "./sockpuppet/platform-runtime.ts";
export type { PlatformService } from "$/platforms/mod.ts";
