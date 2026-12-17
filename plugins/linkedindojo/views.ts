import type {
  BaseAccount,
  BaseBoundBrowser,
  BaseContact,
  BaseInboxView,
  BaseThreadView,
} from "@bernays/server/views";
import type { LinkedInAnchor } from "./schemas.ts";

export type LinkedInAccount = BaseAccount<"linkedin">;

export type LinkedInBrowser = BaseBoundBrowser & {
  readonly restrictions: Readonly<Record<string, string>>;
  readonly weeklyInvitesRemaining: number;
} & (
  | { readonly authStatus: "authenticated"; readonly profileViewingMode: "full" }
  | { readonly authStatus: "challenged"; readonly challengeType: string }
  | { readonly authStatus: "expired" | "unknown" }
);

export interface LinkedInContact extends BaseContact<"linkedin"> {
  readonly memberId: string;
  readonly connectionDegree?: "1st";
  readonly lastInteraction?: string;
  readonly hasReplied?: boolean;
  readonly lastReplyAt?: string;
}

export interface LinkedInIndexMeta {
  readonly lastActivity: string;
  readonly unreadCount: number;
  readonly isSponsored: boolean;
}

export interface LinkedInThread extends BaseThreadView<LinkedInAnchor>, LinkedInIndexMeta {}

export interface LinkedInInbox extends BaseInboxView<LinkedInIndexMeta> {
  readonly pendingInvitations: number;
  readonly weeklyInvitesRemaining: number;
  readonly syncedAt?: string;
}
