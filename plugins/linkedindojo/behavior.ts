import type { BrowserConfigId, CanonicalId, ParticipantId, ThreadId } from "@bernays/server/core";
import type { PlatformBehavior } from "@bernays/server/platforms";
import { makeInjectorTag } from "@bernays/server/projections";
import {
  addGraphMessage,
  calculateUnreadCount,
  emptyGraphState,
  type GraphState,
  threadNodes,
} from "@bernays/server/views";
import {
  LINKEDIN_DOJO_SCOPE,
  type LinkedInAnchor,
  type LinkedInDojoAuthObserved,
  type LinkedInDojoEvent,
  type LinkedInDojoScope,
} from "./schemas.ts";
import type {
  LinkedInAccount,
  LinkedInBrowser,
  LinkedInContact,
  LinkedInInbox,
  LinkedInIndexMeta,
  LinkedInThread,
} from "./views.ts";

interface Conversation {
  anchor: LinkedInAnchor;
  membershipObservedAt?: string;
  roots: Set<CanonicalId>;
  last?: CanonicalId;
  lastReplyAt: Map<ParticipantId, string>;
}

interface BrowserState {
  authStatus: LinkedInDojoAuthObserved["status"];
  challengeType?: string;
  restrictions: Map<string, string>;
}

export interface LinkedInDojoPluginState {
  readonly graph: GraphState;
  readonly conversations: Map<ThreadId, Conversation>;
  readonly browsers: Map<ParticipantId<"linkedin">, Map<BrowserConfigId, BrowserState>>;
}

type MessageEvent = Extract<LinkedInDojoEvent, { threadId: ThreadId }>;

const applyMessage = (platform: LinkedInDojoPluginState, event: MessageEvent): void => {
  const { graph, conversations } = platform;
  const id = event.threadId;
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
  if (event.type === "AnchorMessageObserved") {
    // A replayed message may carry an old participant list.
    if (!conversation.membershipObservedAt && !conversation.roots.size) {
      conversation.anchor = event.anchor;
    }
    conversation.roots.add(event.canonicalId);
  }

  let message;
  if (event.type === "MessageSent") {
    if (!conversation.last || !conversation.anchor.participants.includes(event.accountId)) return;
    message = {
      ...event,
      kind: "reply" as const,
      predecessorId: conversation.last,
      senderId: event.accountId,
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

const materializeThread = (
  platform: LinkedInDojoPluginState,
  viewerId: ParticipantId<"linkedin">,
  threadId: ThreadId,
  since?: string,
): LinkedInThread | undefined => {
  const conversation = platform.conversations.get(threadId);
  if (!conversation?.anchor.participants.includes(viewerId)) return;
  const { anchor, roots } = conversation;
  // A time filter narrows the messages, never the membership history.
  const nodes = threadNodes(platform.graph, roots, (message) =>
    message.threadId === threadId && (!since || message.timestamp >= since)
  );
  const messages = nodes.map(({ message }) => ({
    id: message.canonicalId,
    senderId: message.senderId,
    content: message.content,
    timestamp: message.timestamp,
  }));
  if (!messages.length) return;
  return {
    threadId,
    anchor: { ...anchor, participants: [...anchor.participants] },
    participants: anchor.participants.map((id) => ({ id })),
    messages,
    lastActivity: messages[messages.length - 1].timestamp,
    unreadCount: calculateUnreadCount(messages, viewerId),
    isSponsored: false,
  };
};

export const LinkedInDojoInjector = makeInjectorTag<LinkedInDojoEvent>(
  "LinkedInDojoInjector",
);

export const linkedInDojoBehavior: PlatformBehavior<
  LinkedInDojoScope,
  "linkedin",
  LinkedInDojoEvent,
  LinkedInAnchor,
  LinkedInThread,
  LinkedInInbox,
  LinkedInAccount,
  LinkedInBrowser,
  LinkedInContact,
  LinkedInDojoPluginState
> = {
  scope: LINKEDIN_DOJO_SCOPE,
  identity: "linkedin",

  emptyState: () => ({
    graph: emptyGraphState(),
    conversations: new Map(),
    browsers: new Map(),
  }),

  applyEvent: (platform, event) => {
    if ("threadId" in event) return applyMessage(platform, event);
    let browsers = platform.browsers.get(event.accountId);
    if (!browsers) {
      browsers = new Map();
      platform.browsers.set(event.accountId, browsers);
    }
    let browser = browsers.get(event.configId);
    if (!browser) {
      browser = { authStatus: "unknown", restrictions: new Map() };
      browsers.set(event.configId, browser);
    }
    switch (event.type) {
      case "AuthObserved":
        browser.authStatus = event.status;
        browser.challengeType = event.status === "challenged" ? event.challengeType : undefined;
        break;
      case "RestrictionObserved":
        browser.restrictions.set(event.restrictionType, event.retryAfter ?? new Date().toISOString());
        break;
      case "RestrictionCleared":
        browser.restrictions.delete(event.restrictionType);
        break;
    }
  },

  materializeThread,

  materializeInbox: (platform, viewerId, since) => {
    const byThreadId: Record<string, LinkedInIndexMeta> = {};
    for (const id of platform.conversations.keys()) {
      const thread = materializeThread(platform, viewerId, id, since);
      if (!thread) continue;
      const { lastActivity, unreadCount, isSponsored } = thread;
      byThreadId[id] = { lastActivity, unreadCount, isSponsored };
    }
    return { byThreadId, pendingInvitations: 0, weeklyInvitesRemaining: 100, syncedAt: undefined };
  },

  materializeContact: (platform, viewerId, participantId) => {
    let lastInteraction: string | undefined;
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
    if (!sharedConversation) return;
    return {
      id: participantId,
      memberId: participantId.slice("linkedin:".length),
      connectionDegree: direct ? "1st" : undefined,
      lastInteraction,
      hasReplied: lastReplyAt ? true : undefined,
      lastReplyAt,
    };
  },

  materializeBrowsers: (
    platform: LinkedInDojoPluginState,
    account: LinkedInAccount,
    runningConfigIds: ReadonlySet<BrowserConfigId>,
  ): readonly LinkedInBrowser[] => {
    const browsers = platform.browsers.get(account.id);
    const effectiveRunningIds = runningConfigIds.size > 0
      ? runningConfigIds
      : new Set(account.browserBindings.map((b) => b.configId));

    return account.browserBindings.map((binding): LinkedInBrowser => {
      const bs = browsers?.get(binding.configId);
      const authStatus = bs?.authStatus ?? "unknown";

      const restrictions: Record<string, string> = {};
      if (bs) {
        const nowIso = new Date().toISOString();
        for (const [type, retryAfter] of bs.restrictions) {
          if (retryAfter > nowIso) {
            restrictions[type] = retryAfter;
          }
        }
      }

      const base = {
        configId: binding.configId,
        isRunning: effectiveRunningIds.has(binding.configId),
        metadata: binding.metadata,
        restrictions,
        weeklyInvitesRemaining: 100,
      };

      switch (authStatus) {
        case "authenticated":
          return {
            ...base,
            authStatus: "authenticated" as const,
            profileViewingMode: "full" as const,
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
  },
};
