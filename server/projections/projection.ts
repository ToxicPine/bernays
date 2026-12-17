// src/projections/projection.ts
// Type-safe, filtered access to the event store (read-side mirror of Injection)

import { Effect, Stream } from "effect";
import type { z } from "zod";
import type { EventId, Scope } from "$/core/branded.ts";
import {
  type EventStoreError,
  type EventStoreService,
  type StorableEvent,
} from "$/store/mod.ts";

// =============================================================================
// Projection Interface
// =============================================================================

/**
 * Projection provides type-safe, filtered, reactive access to the event store.
 *
 * Guarantees:
 * 1. Filtering by scope at the store level
 * 2. Zod validation against the scope's schema
 * 3. Type narrowing to the scope's event union
 *
 * Events that fail validation are filtered out with a warning.
 */
export interface Projection<TEvent extends StorableEvent> {
  readonly scope: Scope;

  /** One-shot query (for startup hydration and API reads). */
  readonly query: (
    since?: string,
  ) => Effect.Effect<readonly TEvent[], EventStoreError>;

  /** Reactive stream of validated events (for background state fiber). */
  readonly subscribe: (
    after?: EventId,
  ) => Stream.Stream<readonly TEvent[], EventStoreError>;
}

// =============================================================================
// Zod validation helper (shared by query and subscribe)
// =============================================================================

const validateChunk = <TEvent extends StorableEvent>(
  events: readonly StorableEvent[],
  schema: z.ZodType<TEvent>,
  scope: Scope,
): Effect.Effect<readonly TEvent[]> => {
  const validated: TEvent[] = [];
  const warnings: Effect.Effect<void>[] = [];

  for (const event of events) {
    const parseResult = schema.safeParse(event);
    if (parseResult.success) {
      validated.push(parseResult.data);
    } else {
      warnings.push(
        Effect.logWarning("Event validation failed in projection", {
          scope,
          eventId: event.eventId,
          type: event.type,
        }),
      );
    }
  }

  if (warnings.length === 0) return Effect.succeed(validated);

  return Effect.gen(function* () {
    yield* Effect.all(warnings, { discard: true });
    return validated;
  });
};

export const makeProjection = <E extends StorableEvent>(
  store: EventStoreService,
  scope: Scope,
  schema: z.ZodType<E>,
): Projection<E> => ({
  scope,
  query: (since) =>
    store.fetch({ type: "byScope", scope, since }).pipe(
      Effect.flatMap((events) => validateChunk(events, schema, scope)),
    ),
  subscribe: (after) =>
    store.subscribe(scope, after).pipe(
      Stream.mapEffect((chunk) => validateChunk(chunk, schema, scope)),
      Stream.filter((chunk) => chunk.length > 0),
    ),
});
