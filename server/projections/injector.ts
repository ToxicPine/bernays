// src/projections/injector.ts
// Type-safe, validated writes to the event store (write-side mirror of Projection)

import { Effect } from "effect";
import type { z } from "zod";
import type { ParticipantId, Scope } from "$/core/branded.ts";
import type { EventStoreService, StorableEvent } from "$/store/mod.ts";

// =============================================================================
// Error
// =============================================================================

export type InjectorErrorCode = "ValidationFailed" | "AppendFailed";

export interface InjectorError {
  readonly code: InjectorErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export const createInjectorError = (
  code: InjectorErrorCode,
  message: string,
  cause?: unknown,
): InjectorError => ({ code, message, cause });

// =============================================================================
// Injector Interface
// =============================================================================

// Account-bound injectors supply the owner before validating the stored event.
type InjectorInput<E> = E extends { accountId: ParticipantId } ? Omit<E, "accountId"> : E;

/**
 * Injector provides type-safe, validated writes to the event store.
 *
 * Guarantees:
 * 1. Zod validation against the scope's schema before append
 * 2. Type safety for the scope's event union
 * 3. Atomic append to the underlying store
 *
 * This is the write-side mirror of Projection:
 * - Projection validates on read
 * - Injector validates on write
 */
export interface Injector<TEvent extends StorableEvent> {
  readonly scope: Scope;

  /** Append a single event after validation. */
  readonly append: (event: InjectorInput<TEvent>) => Effect.Effect<void, InjectorError>;
}

export const makeInjector = <E extends StorableEvent>(
  store: EventStoreService,
  scope: Scope,
  schema: z.ZodType<E>,
  accountId?: ParticipantId,
): Injector<E> => ({
  scope,
  append: (event) =>
    Effect.gen(function* () {
      const result = schema.safeParse(accountId ? { ...event, accountId } : event);
      if (!result.success || result.data.scope !== scope) {
        return yield* Effect.fail(createInjectorError(
          "ValidationFailed",
          result.success ? "Event scope mismatch" : result.error.message,
          result.error,
        ));
      }
      yield* store.append([result.data]).pipe(
        Effect.mapError((err) => createInjectorError("AppendFailed", err.message, err)),
      );
    }),
});
