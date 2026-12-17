// The Dojo uses the same conversations and viewer rules as LinkedIn, in its own scope.
import type { BrowserConfigId } from "@bernays/server/core";
import { linkedInBehavior } from "../linkedin/behavior.ts";
import { emptyAccountState, type LinkedInPluginState } from "../linkedin/state.ts";
import type { PlatformBehavior } from "@bernays/server/platforms";
import { makeInjectorTag } from "@bernays/server/projections";

import type { LinkedInAnchor } from "../linkedin/schemas.ts";
import type {
  LinkedInInbox,
  LinkedInThread,
} from "../linkedin/views.ts";
import type { LinkedInAccount } from "../linkedin/account.ts";
import type { LinkedInBrowser, LinkedInChallengeType } from "../linkedin/browser.ts";
import type { LinkedInContact } from "../linkedin/contact.ts";

import {
  LINKEDIN_DOJO_SCOPE,
  type LinkedInDojoEvent,
  type LinkedInDojoScope,
} from "./schemas.ts";

const LINKEDIN_IDENTITY = "linkedin" as const;
type LinkedInIdentity = typeof LINKEDIN_IDENTITY;

export type LinkedInDojoPluginState = LinkedInPluginState;

export const LinkedInDojoInjector = makeInjectorTag<LinkedInDojoEvent>(
  "LinkedInDojoInjector",
);

export const linkedInDojoBehavior: PlatformBehavior<
  LinkedInDojoScope,
  LinkedInIdentity,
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
  identity: LINKEDIN_IDENTITY,

  emptyState: linkedInBehavior.emptyState,
  materializeInbox: linkedInBehavior.materializeInbox,
  materializeThread: linkedInBehavior.materializeThread,
  materializeContact: linkedInBehavior.materializeContact,

  applyEvent: (platform, event) => {
    if ("threadId" in event) return linkedInBehavior.applyEvent(platform, event);
    let state = platform.accounts.get(event.accountId);
    if (!state) {
      state = emptyAccountState();
      platform.accounts.set(event.accountId, state);
    }

    switch (event.type) {
      case "AuthObserved": {
        const configId = event.configId;
        let bs = state.browserStatus.get(configId);
        if (!bs) {
          bs = { authStatus: "unknown", restrictions: new Map() };
          state.browserStatus.set(configId, bs);
        }
        bs.authStatus = event.status;
        if (event.status === "challenged" && event.challengeType) {
          bs.challengeType = event.challengeType as LinkedInChallengeType;
        } else {
          bs.challengeType = undefined;
        }
        break;
      }

      case "RestrictionObserved": {
        let bs = state.browserStatus.get(event.configId);
        if (!bs) {
          bs = { authStatus: "unknown", restrictions: new Map() };
          state.browserStatus.set(event.configId, bs);
        }
        bs.restrictions.set(
          event.restrictionType,
          event.retryAfter ?? new Date().toISOString(),
        );
        break;
      }

      case "RestrictionCleared": {
        const bs = state.browserStatus.get(event.configId);
        if (bs) {
          bs.restrictions.delete(event.restrictionType);
        }
        break;
      }
    }
  },

  materializeBrowsers: (
    platform: LinkedInDojoPluginState,
    account: LinkedInAccount,
    runningConfigIds: ReadonlySet<BrowserConfigId>,
  ): readonly LinkedInBrowser[] => {
    const state = platform.accounts.get(account.id);
    const effectiveRunningIds = runningConfigIds.size > 0
      ? runningConfigIds
      : new Set(account.browserBindings.map((b) => b.configId));

    return account.browserBindings.map((binding): LinkedInBrowser => {
      const bs = state?.browserStatus.get(binding.configId);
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
        weeklyInvitesRemaining: 100 as number | undefined,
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
