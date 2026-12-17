import { Effect, Layer } from "effect";
import { CorrelationId, EventId, type ParticipantId, ThreadId } from "$/core/branded.ts";
import { makeJournalScope } from "$/core/scope.ts";
import { JournalEntrySchema } from "$/events/journal.ts";
import { makeInjector, makeProjection } from "$/projections/mod.ts";
import { EventStoreTag } from "$/store/mod.ts";
import { Journal, JournalError, type JournalService } from "./services.ts";

export const makeJournalLayer = (
  participantId: ParticipantId,
  generateCorrelationId = () => CorrelationId(crypto.randomUUID()),
) =>
  Layer.effect(Journal, Effect.gen(function* () {
    const store = yield* EventStoreTag;
    const scope = makeJournalScope(participantId);
    const injector = makeInjector(store, scope, JournalEntrySchema);
    const projection = makeProjection(store, scope, JournalEntrySchema);

    return {
      record: ({ threadId, ...fields }) =>
        Effect.suspend(() => injector.append({
          ...fields,
          scope,
          type: "Entry",
          eventId: EventId(crypto.randomUUID()),
          correlationId: generateCorrelationId(),
          timestamp: new Date().toISOString(),
          participantId,
          ...(threadId ? { threadId: ThreadId(threadId) } : {}),
        })).pipe(
          Effect.mapError((cause) => new JournalError({ operation: "record", cause })),
        ),
      entries: (since) =>
        projection.query(since).pipe(
          Effect.mapError((cause) => new JournalError({ operation: "entries", cause })),
          Effect.map((events) =>
            [...events].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
          ),
        ),
    } satisfies JournalService;
  }));
