// tests/plugins/messageboard/mod.ts
// PlatformDefinition, tags, and layers for the messageboard test plugin.

import { Context, Effect } from "effect";
import type { Page } from "playwright";
import { makePlatformLayer, type PlatformDependencies } from "@bernays/server/runtime";
import {
  definePlatform,
  type PlatformService,
} from "@bernays/server/platforms";
import {
  CanonicalId,
  CorrelationId,
  EventId,
  hash,
  ParticipantId,
} from "@bernays/server/core";

import {
  MESSAGEBOARD_SCOPE,
  MessageBoardAnchorSchema,
  MessageBoardEventSchema,
} from "./schemas.ts";
import { messageBoardBehavior, type MessageBoardTypes } from "./behavior.ts";
import type { MessageBoardAccount } from "./account.ts";

export const messageBoardPlatform = definePlatform<MessageBoardTypes>({
  scope: MESSAGEBOARD_SCOPE,
  identity: "messageboard",
  eventSchema: MessageBoardEventSchema,
  anchorSchema: MessageBoardAnchorSchema,
  behavior: messageBoardBehavior,
});

// =============================================================================
// Actions
// =============================================================================

const BOARD_URL = "https://board.test";
const BOARD_API_KEY = "test-key";

export type MessageBoardActionError =
  | { readonly code: "ReadFailed"; readonly message: string }
  | { readonly code: "PostFailed"; readonly message: string };

export interface MessageBoardActions {
  readonly readMessages: () => () => Effect.Effect<
    void,
    MessageBoardActionError
  >;
  readonly postMessage: () => (
    content: string,
  ) => Effect.Effect<
    { success: true; messageId: string },
    MessageBoardActionError
  >;
}

export interface MessageBoardActionDeps {
  readonly page: Page;
}

export const makeMessageBoardActions = (
  deps: MessageBoardActionDeps,
) => ({ account, injector }: PlatformDependencies<MessageBoardTypes>): MessageBoardActions => ({
  readMessages: () => () =>
    Effect.gen(function* () {
      const messages = yield* Effect.tryPromise({
        try: () =>
          deps.page.evaluate(
            async ({ url, key }: { url: string; key: string }) => {
              const res = await fetch(`${url}/messages`, {
                headers: { "Authorization": `Bearer ${key}` },
              });
              return res.json() as Promise<
                Array<{
                  id: string;
                  author: string;
                  content: string;
                  timestamp: string;
                }>
              >;
            },
            { url: BOARD_URL, key: BOARD_API_KEY },
          ),
        catch: (err) => ({
          code: "ReadFailed" as const,
          message: String(err),
        }),
      });

      yield* Effect.forEach(
        messages,
        (msg) =>
          Effect.gen(function* () {
            const canonicalId = yield* Effect.promise(() =>
              hash("messageboard", msg.author, msg.content, msg.timestamp).then(
                CanonicalId,
              )
            );
            yield* injector.append({
              kind: "anchor",
              scope: MESSAGEBOARD_SCOPE,
              type: "AnchorMessageObserved",
              eventId: EventId(crypto.randomUUID()),
              correlationId: CorrelationId(crypto.randomUUID()),
              timestamp: msg.timestamp,
              canonicalId,
              senderId: ParticipantId("messageboard", msg.author),
              content: msg.content,
              anchor: { boardMessageId: msg.id },
            }).pipe(
              Effect.mapError((e) => ({
                code: "ReadFailed" as const,
                message: e.message,
              })),
            );
          }),
        { discard: true },
      );
    }),

  postMessage: () => (content: string) =>
    Effect.gen(function* () {
      const authorId = account.id.split(":")[1] ?? account.id;

      const result = yield* Effect.tryPromise({
        try: () =>
          deps.page.evaluate(
            async (
              {
                url,
                key,
                body,
              }: {
                url: string;
                key: string;
                body: { author: string; content: string };
              },
            ) => {
              const res = await fetch(`${url}/messages`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  "Authorization": `Bearer ${key}`,
                },
                body: JSON.stringify(body),
              });
              return res.json() as Promise<{ id: string; timestamp: string }>;
            },
            {
              url: BOARD_URL,
              key: BOARD_API_KEY,
              body: { author: authorId, content },
            },
          ),
        catch: (err) => ({
          code: "PostFailed" as const,
          message: String(err),
        }),
      });

      const canonicalId = yield* Effect.promise(() =>
        hash("messageboard", authorId, content, result.timestamp).then(
          CanonicalId,
        )
      );

      yield* injector.append({
        scope: MESSAGEBOARD_SCOPE,
        type: "MessageSent",
        eventId: EventId(crypto.randomUUID()),
        correlationId: CorrelationId(crypto.randomUUID()),
        timestamp: result.timestamp,
        canonicalId,
        senderId: account.id,
        content,
        boardMessageId: result.id,
      }).pipe(
        Effect.mapError((e) => ({
          code: "PostFailed" as const,
          message: e.message,
        })),
      );

      return { success: true as const, messageId: result.id };
    }),
});

// =============================================================================
// Platform tag & layer
// =============================================================================

export class MessageBoardPlatform extends Context.Service<
  MessageBoardPlatform,
  PlatformService<MessageBoardTypes, MessageBoardActions>
>()("messageboard/Platform") {}

export const makeMessageBoardPlatformLayer = (
  account: MessageBoardAccount,
  actions: ReturnType<typeof makeMessageBoardActions>,
) => makePlatformLayer(MessageBoardPlatform, {
  platform: messageBoardPlatform,
  account,
  actions,
});

// Re-exports
export {
  MESSAGEBOARD_SCOPE,
  type MessageBoardEvent,
  MessageBoardEventSchema,
  type MessageBoardScope,
} from "./schemas.ts";
export {
  messageBoardBehavior,
  type MessageBoardPluginState,
} from "./behavior.ts";
export type { MessageBoardAccount } from "./account.ts";
