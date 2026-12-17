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
  readonly append: (event: TEvent) => Effect.Effect<void, InjectorError>;
}

// The account layer supplies the owner before validating the stored event.
export type AccountInjector<E extends StorableEvent> = Injector<
  E extends { accountId: ParticipantId } ? Omit<E, "accountId"> : E
>;

export const makeInjector = <E extends StorableEvent>(
  store: EventStoreService,
  scope: Scope,
  schema: z.ZodType<E>,
) => {
  const submit = (
    payload: unknown,
    check?: (event: E) => Effect.Effect<void, InjectorError>,
  ) =>
    Effect.gen(function* () {
      const result = schema.safeParse(payload);
      if (!result.success || result.data.scope !== scope) {
        return yield* Effect.fail(createInjectorError(
          "ValidationFailed",
          result.success ? "Event scope mismatch" : result.error.message,
          result.error,
        ));
      }
      if (check) yield* check(result.data);
      yield* store.append([result.data]).pipe(
        Effect.mapError((err) => createInjectorError("AppendFailed", err.message, err)),
      );
      return result.data;
    });

  return {
    scope,
    submit,
    append: (event: E) => Effect.asVoid(submit(event)),
  };
};
