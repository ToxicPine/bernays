import { definePlatform } from "@bernays/server/platforms";
import { LINKEDIN_SCOPE, LinkedInAnchorSchema, LinkedInEventSchema } from "./schemas.ts";
import { linkedInBehavior, type LinkedInTypes } from "./behavior.ts";

export const linkedInPlatform = definePlatform<LinkedInTypes>({
  scope: LINKEDIN_SCOPE,
  identity: "linkedin",
  eventSchema: LinkedInEventSchema,
  anchorSchema: LinkedInAnchorSchema,
  behavior: linkedInBehavior,
});

export type { LinkedInTypes } from "./behavior.ts";

// =============================================================================
// Re-exports
// =============================================================================

// Scope
export { LINKEDIN_SCOPE, type LinkedInScope } from "./schemas.ts";

// Schemas (events)
export {
  type LinkedInAnchor,
  LinkedInConversationParticipantsObservedSchema,
  type LinkedInAnchorMessageObserved,
  LinkedInAnchorMessageObservedSchema,
  LinkedInAnchorSchema,
  type LinkedInAuthObserved,
  LinkedInAuthObservedSchema,
  type LinkedInConnectionAccepted,
  LinkedInConnectionAcceptedSchema,
  type LinkedInConnectionRejected,
  LinkedInConnectionRejectedSchema,
  type LinkedInConnectionRequestSent,
  LinkedInConnectionRequestSentSchema,
  type LinkedInConnectionStatusUnknown,
  LinkedInConnectionStatusUnknownSchema,
  type LinkedInConversationsSynced,
  LinkedInConversationsSyncedSchema,
  type LinkedInEvent,
  LinkedInEventSchema,
  type LinkedInInvitationWithdrawn,
  LinkedInInvitationWithdrawnSchema,
  type LinkedInMessageMutated,
  LinkedInMessageMutatedSchema,
  type LinkedInMessageObserved,
  LinkedInMessageObservedSchema,
  type LinkedInMessageRequestSent,
  LinkedInMessageRequestSentSchema,
  type LinkedInMessageSent,
  LinkedInMessageSentSchema,
  type LinkedInProfileViewed,
  LinkedInProfileViewedSchema,
  type LinkedInRestrictionCleared,
  LinkedInRestrictionClearedSchema,
  type LinkedInRestrictionObserved,
  LinkedInRestrictionObservedSchema,
  type LinkedInRestrictionType,
  LinkedInRestrictionTypeSchema,
  type LinkedInTwoFactorChallengeObserved,
  LinkedInTwoFactorChallengeObservedSchema,
  type LinkedInTwoFactorResultObserved,
  LinkedInTwoFactorResultObservedSchema,
  type LinkedInUserFollowed,
  LinkedInUserFollowedSchema,
} from "./schemas.ts";

// Views
export type {
  LinkedInInbox,
  LinkedInIndexMeta,
  LinkedInThread,
} from "./views.ts";

// Browser
export type {
  LinkedInAuthStatus,
  LinkedInBrowser,
  LinkedInBrowserBase,
  LinkedInChallengeType,
  LinkedInProfileViewingMode,
} from "./browser.ts";

// Contact
export type { LinkedInContact } from "./contact.ts";

// Account
export {
  createPostgresLinkedInAccountStore,
  type LinkedInAccount,
  LinkedInAccountStore,
  type LinkedInAccountStoreService,
  makeInMemoryLinkedInAccountStoreLayer,
  type PostgresLinkedInAccountStoreOptions,
} from "./account.ts";

// State
export { emptyLinkedInState, type LinkedInPluginState } from "./state.ts";
export type {
  BrowserStatusState,
  ContactState,
  InvitationState,
} from "./state.ts";

// Behavior
export { linkedInBehavior } from "./behavior.ts";

// Service (Platform Tag & Actions)
export {
  type BeginSignInResult,
  ConnectionErrorCode,
  type ConnectionRequestResult,
  FollowErrorCode,
  type FollowUserResult,
  type InvitationWithdrawnResult,
  type LinkedInActions,
  LinkedInPlatform,
  type LinkedInService,
  makeLinkedInActions,
  MessageRequestErrorCode,
  type MessageRequestSentResult,
  type MessageSentResult,
  ProfileErrorCode,
  type ProfileViewedResult,
  RestrictionErrorCode,
  type SendMessageError,
  SendMessageErrorCode,
  type SignInError,
  SignInErrorCode,
  TwoFactorErrorCode,
  type TwoFactorResult,
} from "./service.ts";

// Sync
export { makeLinkedInSync } from "./sync.ts";

// Infra (optional, for multi-account)
export {
  type CacheResourceSettings,
  defaultCacheSettings,
  type EnsureTarget,
  type LinkedInCacheSettings,
  LinkedInInfra,
  type LinkedInInfraService,
  type LinkedInPublicState,
  type WatchTopic,
} from "./infra.ts";

// TOML utilities
export {
  type CredentialsMap,
  getCredentials,
  type LinkedInCredentials,
  LinkedInCredentialsSchema,
  type LoadResult,
  loadLinkedInAccountsFromToml,
  parseLinkedInAccountsToml,
} from "./toml.ts";
