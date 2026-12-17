// src/platforms/mod.ts
// Platform definitions - PlatformBehavior and PlatformDefinition interfaces

import type { Effect } from "effect";
import type { z } from "zod";
import type { BrowserConfigId, ThreadId } from "$/core/branded.ts";
import type { StorableEvent } from "$/store/mod.ts";
import type { BaseInboxView } from "$/views/inbox.ts";
import type { BaseThreadView } from "$/views/thread.ts";
import type { BaseAccount, BaseBoundBrowser } from "$/views/browser.ts";
import type { BaseContact } from "$/views/contact.ts";

export { definePlatform, type Platform, type PlatformService, type PlatformState } from "./service.ts";

// =============================================================================
// Execute Error
// =============================================================================

export type ExecuteErrorCode = string & { readonly _brand: "ExecuteErrorCode" };

/** Branded constructor for ExecuteErrorCode */
export const ExecuteErrorCode = (code: string): ExecuteErrorCode =>
  code as ExecuteErrorCode;

export interface ExecuteError {
  readonly _tag: "ExecuteError";
  readonly code: ExecuteErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export const executeError = (
  code: ExecuteErrorCode,
  message: string,
  cause?: unknown,
): ExecuteError => ({ _tag: "ExecuteError", code, message, cause });

// =============================================================================
// Platform Method (Curried Effects)
// =============================================================================

/**
 * Options for executing a platform action.
 * Allows specifying which browser to prefer.
 */
export interface ExecuteOptions {
  readonly preferConfigId?: BrowserConfigId;
}

/**
 * All platform effects follow a curried pattern for consistent browser selection.
 *
 * Usage:
 * ```typescript
 * // Default browser selection
 * yield* platform.actions.sendMessage()(threadId, content);
 *
 * // Explicit browser preference
 * yield* platform.actions.sendMessage({ preferConfigId: mobileId })(threadId, content);
 * ```
 */
export type PlatformMethod<
  TArgs extends readonly unknown[],
  TResult,
  TError = ExecuteError,
> = (
  options?: ExecuteOptions,
) => (...args: TArgs) => Effect.Effect<TResult, TError>;

/** One set of associated types per plugin, shared by its reducer, views and layer. */
export interface PlatformTypes {
  readonly event: StorableEvent;
  readonly state: unknown;
  readonly account: BaseAccount;
  readonly thread: BaseThreadView<unknown>;
  readonly inbox: BaseInboxView<unknown>;
  readonly browser: BaseBoundBrowser;
  readonly contact: BaseContact<string>;
}

export interface PlatformBehavior<P extends PlatformTypes> {
  readonly emptyState: () => P["state"];
  readonly applyEvent: (state: P["state"], event: P["event"]) => void;
  readonly materializeInbox: (
    state: P["state"],
    accountId: P["account"]["id"],
    since?: string,
  ) => P["inbox"];
  readonly materializeThread: (
    state: P["state"],
    viewerId: P["account"]["id"],
    threadId: ThreadId,
    since?: string,
  ) => P["thread"] | undefined;
  readonly materializeBrowsers: (
    state: P["state"],
    account: P["account"],
    running: ReadonlySet<BrowserConfigId>,
  ) => readonly P["browser"][];
  readonly materializeContact?: (
    state: P["state"],
    viewerId: P["account"]["id"],
    participantId: P["account"]["id"],
  ) => P["contact"] | undefined;
}

export interface PlatformDefinition<P extends PlatformTypes> {
  readonly scope: P["event"]["scope"];
  /** A simulation can share the production identity namespace. */
  readonly identity: P["account"]["id"]["__scope"];
  readonly eventSchema: z.ZodType<P["event"]>;
  readonly anchorSchema: z.ZodType<P["thread"]["anchor"]>;
  readonly behavior: PlatformBehavior<P>;
}
