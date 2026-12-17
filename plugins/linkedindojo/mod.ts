// plugins/linkedindojo/mod.ts
// LinkedIn Dojo platform definition — browser-free testing environment

import { definePlatform } from "@bernays/server/platforms";

import {
  LINKEDIN_DOJO_SCOPE,
  LinkedInAnchorSchema,
  LinkedInDojoEventSchema,
} from "./schemas.ts";
import { linkedInDojoBehavior, type LinkedInDojoTypes } from "./behavior.ts";

export const linkedInDojoPlatform = definePlatform<LinkedInDojoTypes>({
  scope: LINKEDIN_DOJO_SCOPE,
  identity: "linkedin",
  eventSchema: LinkedInDojoEventSchema,
  anchorSchema: LinkedInAnchorSchema,
  behavior: linkedInDojoBehavior,
});

// =============================================================================
// Re-exports
// =============================================================================

export { LINKEDIN_DOJO_SCOPE } from "./schemas.ts";

export {
  LinkedInDojoConversationParticipantsObservedSchema,
  type LinkedInDojoAnchorMessageObserved,
  LinkedInDojoAnchorMessageObservedSchema,
  type LinkedInDojoAuthObserved,
  LinkedInDojoAuthObservedSchema,
  type LinkedInDojoEvent,
  LinkedInDojoEventSchema,
  type LinkedInDojoMessageObserved,
  LinkedInDojoMessageObservedSchema,
  type LinkedInDojoMessageSent,
  LinkedInDojoMessageSentSchema,
  type LinkedInDojoRestrictionCleared,
  LinkedInDojoRestrictionClearedSchema,
  type LinkedInDojoRestrictionObserved,
  LinkedInDojoRestrictionObservedSchema,
} from "./schemas.ts";

export {
  linkedInDojoBehavior,
  type LinkedInDojoTypes,
  type LinkedInDojoPluginState,
} from "./behavior.ts";

export type { LinkedInAnchor } from "./schemas.ts";
export type {
  LinkedInAccount,
  LinkedInBrowser,
  LinkedInContact,
  LinkedInInbox,
  LinkedInThread,
} from "./views.ts";
