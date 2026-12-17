// plugins/linkedin/state.ts
// LinkedIn plugin state — the mutable accumulator that events fold into.
// All views are derived from this state via pure materialization functions.

import type { CanonicalId, ParticipantId, ThreadId } from "@bernays/server/core";
import type { LinkedInAnchor } from "./schemas.ts";
import type { GraphState } from "@bernays/server/views";
import { emptyGraphState } from "@bernays/server/views";
import type {
  LinkedInAuthStatus,
  LinkedInChallengeType,
  LinkedInProfileViewingMode,
} from "./browser.ts";

// =============================================================================
// Plugin State
// =============================================================================

/**
 * Per-target invitation tracking entry.
 */
export interface InvitationState {
  invitationId?: string;
  sentAt: string;
  status: "pending" | "accepted" | "rejected" | "withdrawn" | "unknown";
}

/**
 * Per-browser status tracking entry.
 */
export interface BrowserStatusState {
  authStatus: LinkedInAuthStatus;
  challengeType?: LinkedInChallengeType;
  profileViewingMode?: LinkedInProfileViewingMode;
  lastLiAt?: string;
  restrictions: Map<string, string>; // restrictionType → retryAfter ISO
}

/**
 * Per-contact tracking entry.
 */
export interface ContactState {
  connectionDegree?: "self" | "1st" | "2nd" | "3rd" | "out";
  sharedGroups?: string[];
  sharedEvents?: string[];
  lastInteraction?: string;
}

export interface Conversation {
  anchor: LinkedInAnchor;
  membershipObservedAt?: string;
  // Different sync windows can start at different messages in the same conversation.
  roots: Set<CanonicalId>;
  last?: CanonicalId;
  lastReplyAt: Map<ParticipantId, string>;
}

export interface LinkedInPluginState {
  readonly graph: GraphState;
  readonly conversations: Map<ThreadId, Conversation>;
  readonly threadIds: Map<string, ThreadId>;
  readonly contacts: Map<ParticipantId<"linkedin">, { profileUrl: string }>;
  readonly accounts: Map<ParticipantId<"linkedin">, LinkedInAccountState>;
}

export interface LinkedInAccountState {
  /** Connection tracking: targetId → invitation state */
  pendingInvitations: Map<string, InvitationState>;

  /** Timestamps of ConnectionRequestSent events for rolling 7-day window */
  weeklyInviteTimestamps: string[];

  /** Per-browser status (keyed by configId) */
  browserStatus: Map<string, BrowserStatusState>;

  /** Contact directory — built from observations */
  contacts: Map<ParticipantId<"linkedin">, ContactState>;

  /** Last successful sync timestamp */
  lastSyncedAt?: string;
}

// =============================================================================
// Empty State Constructor
// =============================================================================

export const emptyLinkedInState = (): LinkedInPluginState => ({
  graph: emptyGraphState(),
  conversations: new Map(),
  threadIds: new Map(),
  contacts: new Map(),
  accounts: new Map(),
});

export const emptyAccountState = (): LinkedInAccountState => ({
  pendingInvitations: new Map(),
  weeklyInviteTimestamps: [],
  browserStatus: new Map(),
  contacts: new Map(),
});
