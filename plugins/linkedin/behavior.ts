// plugins/linkedin/behavior.ts
// LinkedIn platform behavior — applyEvent reducer + pure materialization

import {
  type BrowserConfigId,
  ParticipantId,
  type ParticipantId as ParticipantIdType,
  ThreadId,
} from "@bernays/server/core";
import {
  addGraphMessage,
  applyGraphEvent,
  calculateUnreadCount,
  threadNodes,
} from "@bernays/server/views";
import type { PlatformBehavior } from "@bernays/server/platforms";

import type {
  LinkedInAnchor,
  LinkedInEvent,
  LinkedInScope,
} from "./schemas.ts";
import { LINKEDIN_SCOPE } from "./schemas.ts";
import type {
  LinkedInInbox,
  LinkedInIndexMeta,
  LinkedInThread,
} from "./views.ts";
import type { LinkedInAccount } from "./account.ts";
import type { LinkedInBrowser } from "./browser.ts";
import type { LinkedInContact } from "./contact.ts";
import {
  type BrowserStatusState,
  type ContactState,
  emptyAccountState,
  emptyLinkedInState,
  type LinkedInAccountState,
  type LinkedInPluginState,
} from "./state.ts";

export type { LinkedInPluginState } from "./state.ts";

// =============================================================================
// Helpers
// =============================================================================

const getOrCreateBrowser = (
  state: LinkedInAccountState,
  configId: string,
): BrowserStatusState => {
  let bs = state.browserStatus.get(configId);
  if (!bs) {
    bs = { authStatus: "unknown", restrictions: new Map() };
    state.browserStatus.set(configId, bs);
  }
  return bs;
};

const contactId = (id: string) => ParticipantId("linkedin", id.replace(/^linkedin:/, ""));

const getOrCreateContact = (state: LinkedInAccountState, id: string): ContactState => {
  const key = contactId(id);
  let contact = state.contacts.get(key);
  if (!contact) {
    contact = {};
    state.contacts.set(key, contact);
  }
  return contact;
};

type MessageEvent = Extract<LinkedInEvent, { threadId: ThreadId }>;

const applyMessage = (platform: LinkedInPluginState, event: MessageEvent): void => {
  const { graph, conversations, threadIds } = platform;
  // Only actions can reference an inbox key instead of a native conversation ID.
  const id = event.type === "MessageSent"
    ? threadIds.get(event.threadId) ?? event.threadId
    : event.threadId;
  let conversation = conversations.get(id);
  if (!conversation) {
    conversation = {
      anchor: { conversationId: id, participants: [] },
      roots: new Set(),
      lastReplyAt: new Map(),
    };
    conversations.set(id, conversation);
  }

  if (event.type === "ConversationParticipantsObserved") {
    if (!conversation.membershipObservedAt || event.timestamp >= conversation.membershipObservedAt) {
      conversation.anchor = { ...conversation.anchor, participants: event.participants };
      conversation.membershipObservedAt = event.timestamp;
    }
    return;
  }
  const existing = graph.nodes.get(event.canonicalId);
  if (existing && existing.message.threadId !== id) return;
  if (event.type === "MessageMutated") {
    applyGraphEvent(graph, event);
    return;
  }

  if (event.type === "AnchorMessageObserved") {
    // A replayed message may carry an old participant list.
    if (!conversation.membershipObservedAt && !conversation.roots.size) {
      conversation.anchor = event.anchor;
    }
    conversation.roots.add(event.canonicalId);
    threadIds.set(event.canonicalId, id);
    threadIds.set(event.anchor.conversationId, id);
  }

  let message;
  if (event.type === "MessageSent") {
    if (!conversation.last || !conversation.anchor.participants.includes(event.accountId)) return;
    message = {
      ...event,
      kind: "reply" as const,
      predecessorId: conversation.last,
      senderId: event.accountId,
      threadId: id,
    };
  } else {
    message = event;
  }
  addGraphMessage(graph, message);
  const last = conversation.last && graph.nodes.get(conversation.last);
  if (!last || last.message.timestamp <= message.timestamp) {
    conversation.last = message.canonicalId;
  }
  if (message.kind === "reply") {
    const replies = conversation.lastReplyAt;
    if ((replies.get(message.senderId) ?? "") < message.timestamp) {
      replies.set(message.senderId, message.timestamp);
    }
  }
};

/** Count invites in the last 7 days from a list of timestamps */
const countWeeklyInvites = (
  timestamps: readonly string[],
  now: Date,
): number => {
  const oneWeekAgo = new Date(now);
  oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
  const cutoff = oneWeekAgo.toISOString();
  let count = 0;
  for (const ts of timestamps) {
    if (ts > cutoff) count++;
  }
  return count;
};

// =============================================================================
// Apply Event — single event reducer (mutates state in place)
// =============================================================================

const applyEvent = (platform: LinkedInPluginState, event: LinkedInEvent): void => {
  if ("threadId" in event) return applyMessage(platform, event);

  let state = platform.accounts.get(event.accountId);
  if (!state) {
    state = emptyAccountState();
    platform.accounts.set(event.accountId, state);
  }

  switch (event.type) {
    // ── Auth events ───────────────────────────────────────────────
    case "AuthObserved": {
      const bs = getOrCreateBrowser(state, event.configId);
      bs.authStatus = event.status;
      if (event.status === "challenged" && event.challengeType) {
        bs.challengeType = event.challengeType;
      } else {
        bs.challengeType = undefined;
      }
      if (event.previousLiAt) {
        bs.lastLiAt = event.previousLiAt;
      }
      if (event.profileViewingMode) {
        bs.profileViewingMode = event.profileViewingMode;
      }
      break;
    }

    case "TwoFactorChallengeObserved":
    case "TwoFactorResultObserved":
      // Informational — auth state captured by AuthObserved
      break;

    // ── Connection events ─────────────────────────────────────────
    case "ConnectionRequestSent": {
      state.weeklyInviteTimestamps.push(event.timestamp);
      state.pendingInvitations.set(event.targetUserId, {
        invitationId: event.invitationId,
        sentAt: event.timestamp,
        status: "pending",
      });
      const c = getOrCreateContact(state, event.targetUserId);
      if (!c.connectionDegree || c.connectionDegree !== "1st") {
        c.connectionDegree = "out";
      }
      break;
    }

    case "ConnectionAccepted": {
      const inv = state.pendingInvitations.get(event.userId);
      if (inv) {
        inv.status = "accepted";
        inv.invitationId = event.invitationId;
      }
      const c = getOrCreateContact(state, event.userId);
      c.connectionDegree = "1st";
      break;
    }

    case "ConnectionRejected": {
      const inv = state.pendingInvitations.get(event.userId);
      if (inv) {
        inv.status = "rejected";
        inv.invitationId = event.invitationId;
      }
      break;
    }

    case "ConnectionStatusUnknown": {
      const inv = state.pendingInvitations.get(event.userId);
      if (inv) {
        inv.status = "unknown";
        inv.invitationId = event.invitationId;
      }
      break;
    }

    case "InvitationWithdrawn": {
      const inv = state.pendingInvitations.get(event.targetUserId);
      if (inv) {
        inv.status = "withdrawn";
        inv.invitationId = event.invitationId;
      }
      break;
    }

    // ── Profile events ────────────────────────────────────────────
    case "ProfileViewed": {
      const c = getOrCreateContact(state, event.targetUserId);
      if (event.profileUrl) {
        const id = contactId(event.targetUserId);
        platform.contacts.set(id, { profileUrl: event.profileUrl });
      }
      if (!c.lastInteraction || event.viewedAt > c.lastInteraction) {
        c.lastInteraction = event.viewedAt;
      }
      break;
    }

    case "UserFollowed":
      // Informational — no state change beyond what events already capture
      break;

    // ── Message request events ────────────────────────────────────
    case "MessageRequestSent": {
      const c = getOrCreateContact(state, event.targetUserId);
      if (!c.lastInteraction || event.timestamp > c.lastInteraction) {
        c.lastInteraction = event.timestamp;
      }
      break;
    }

    // ── Restriction events ────────────────────────────────────────
    case "RestrictionObserved": {
      const bs = getOrCreateBrowser(state, event.configId);
      bs.restrictions.set(
        event.restrictionType,
        event.retryAfter ?? new Date().toISOString(),
      );
      break;
    }

    case "RestrictionCleared": {
      const bs = getOrCreateBrowser(state, event.configId);
      bs.restrictions.delete(event.restrictionType);
      break;
    }

    // ── Sync events ───────────────────────────────────────────────
    case "ConversationsSynced":
      state.lastSyncedAt = event.syncedAt;
      break;
  }
};

// =============================================================================
// View Materialization — pure projections from accumulated state
// =============================================================================

// LinkedIn group members can read the entire conversation, including prior history.
// Check membership before traversing the graph or exposing any thread metadata.
const materializeThread = (
  platform: LinkedInPluginState,
  viewerId: ParticipantIdType<"linkedin">,
  threadId: ThreadId,
  since?: string,
): LinkedInThread | undefined => {
  const id = platform.conversations.has(threadId)
    ? threadId
    : platform.threadIds.get(threadId);
  if (!id) return;
  const conversation = platform.conversations.get(id);
  if (!conversation?.anchor.participants.includes(viewerId)) return;
  const { anchor, roots } = conversation;
  const root = roots.values().next().value;
  if (!root) return;
  // A time filter narrows the messages, never the membership history.
  const nodes = threadNodes(platform.graph, roots, (message) =>
    message.threadId === id && (!since || message.timestamp >= since)
  );
  const messages = nodes.filter((node) => !node.deleted).map(({ message, editedContent }) => ({
    id: message.canonicalId,
    senderId: message.senderId,
    content: editedContent ?? message.content,
    timestamp: message.timestamp,
  }));
  if (!messages.length) return;
  return {
    threadId: ThreadId(root),
    anchor: { ...anchor, participants: [...anchor.participants] },
    participants: anchor.participants.map((id) => ({ id })),
    messages,
    lastActivity: messages[messages.length - 1].timestamp,
    unreadCount: calculateUnreadCount(messages, viewerId),
    isSponsored: false,
  };
};

const materializeInbox = (
  platform: LinkedInPluginState,
  participantId: ParticipantIdType<"linkedin">,
  since?: string,
): LinkedInInbox => {
  const state = platform.accounts.get(participantId) ?? emptyAccountState();
  const byThreadId: Record<string, LinkedInIndexMeta> = {};
  for (const id of platform.conversations.keys()) {
    const thread = materializeThread(platform, participantId, id, since);
    if (!thread) continue;
    const { lastActivity, unreadCount, isSponsored } = thread;
    byThreadId[thread.threadId] = { lastActivity, unreadCount, isSponsored };
  }

  // Count pending invitations (status === "pending")
  let pendingCount = 0;
  for (const inv of state.pendingInvitations.values()) {
    if (inv.status === "pending") pendingCount++;
  }

  const now = new Date();
  const weeklyInvitesSent = countWeeklyInvites(
    state.weeklyInviteTimestamps,
    now,
  );
  const weeklyInvitesRemaining = Math.max(0, 100 - weeklyInvitesSent);

  return {
    byThreadId,
    pendingInvitations: pendingCount,
    weeklyInvitesRemaining,
    syncedAt: state.lastSyncedAt,
  };
};

const materializeBrowsers = (
  platform: LinkedInPluginState,
  account: LinkedInAccount,
  runningConfigIds: ReadonlySet<BrowserConfigId>,
): readonly LinkedInBrowser[] => {
  const state = platform.accounts.get(account.id) ?? emptyAccountState();
  const now = new Date();
  const weeklyInvitesSent = countWeeklyInvites(
    state.weeklyInviteTimestamps,
    now,
  );
  const weeklyInvitesRemaining = Math.max(0, 100 - weeklyInvitesSent);

  return account.browserBindings.map((binding): LinkedInBrowser => {
    const bs = state.browserStatus.get(binding.configId);
    const authStatus = bs?.authStatus ?? "unknown";

    // Filter active restrictions (retryAfter in the future)
    const restrictions: Record<string, string> = {};
    if (bs) {
      const nowIso = now.toISOString();
      for (const [type, retryAfter] of bs.restrictions) {
        if (retryAfter > nowIso) {
          restrictions[type] = retryAfter;
        }
      }
    }

    const base = {
      configId: binding.configId,
      isRunning: runningConfigIds.has(binding.configId),
      metadata: binding.metadata,
      restrictions,
      weeklyInvitesRemaining,
    };

    switch (authStatus) {
      case "authenticated":
        return {
          ...base,
          authStatus: "authenticated" as const,
          profileViewingMode: bs?.profileViewingMode ?? "full",
        };
      case "challenged":
        return {
          ...base,
          authStatus: "challenged" as const,
          challengeType: bs?.challengeType ?? "unknown",
        };
      case "expired":
        return { ...base, authStatus: "expired" as const };
      case "unknown":
      default:
        return { ...base, authStatus: "unknown" as const };
    }
  });
};

const materializeContact = (
  platform: LinkedInPluginState,
  viewerId: ParticipantIdType<"linkedin">,
  participantId: ParticipantIdType<"linkedin">,
): LinkedInContact | undefined => {
  const relationship = platform.accounts.get(viewerId)?.contacts.get(participantId);
  let lastInteraction = relationship?.lastInteraction;
  let lastReplyAt: string | undefined;
  let sharedConversation = false;
  let direct = false;
  for (const { anchor, roots, lastReplyAt: replies } of platform.conversations.values()) {
    if (!anchor.participants.includes(viewerId) || !anchor.participants.includes(participantId)) {
      continue;
    }
    sharedConversation = true;
    if (anchor.participants.length === 2) direct = true;
    for (const root of roots) {
      const timestamp = platform.graph.nodes.get(root)?.message.timestamp;
      if (timestamp && (!lastInteraction || timestamp > lastInteraction)) lastInteraction = timestamp;
    }
    const reply = replies.get(participantId);
    if (reply && (!lastInteraction || reply > lastInteraction)) lastInteraction = reply;
    if (reply && viewerId !== participantId && (!lastReplyAt || reply > lastReplyAt)) {
      lastReplyAt = reply;
    }
  }
  if (!relationship && !sharedConversation) return;
  return {
    id: participantId,
    memberId: participantId.slice("linkedin:".length),
    ...platform.contacts.get(participantId),
    ...relationship,
    connectionDegree: relationship?.connectionDegree ?? (direct ? "1st" : undefined),
    lastInteraction,
    hasReplied: lastReplyAt ? true : undefined,
    lastReplyAt,
  };
};

// =============================================================================
// Behavior Export
// =============================================================================

export const linkedInBehavior = {
  scope: LINKEDIN_SCOPE,
  identity: "linkedin",
  emptyState: emptyLinkedInState,
  applyEvent,
  materializeInbox,
  materializeThread,
  materializeBrowsers,
  materializeContact,
} satisfies PlatformBehavior<
  LinkedInScope,
  "linkedin",
  LinkedInEvent,
  LinkedInAnchor,
  LinkedInThread,
  LinkedInInbox,
  LinkedInAccount,
  LinkedInBrowser,
  LinkedInContact,
  LinkedInPluginState
>;
