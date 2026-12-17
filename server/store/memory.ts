import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import {
  type EventStoreQuery,
  type EventStoreService,
  EventStoreTag,
  type StorableEvent,
} from "./types.ts";
import { createEventIndex, indexEvent } from "./utils.ts";

export const EventStoreInMemory: Layer.Layer<EventStoreTag> = Layer.effect(
  EventStoreTag,
  Effect.gen(function* () {
    const events: StorableEvent[] = [];
    const positions = new Map<string, number>();
    const index = createEventIndex<StorableEvent>();
    const length = yield* SubscriptionRef.make(0);

    const fetch = (
      query?: EventStoreQuery,
    ): Effect.Effect<readonly StorableEvent[]> =>
      Effect.sync(() => {
        const q = query ?? { type: "all" };
        switch (q.type) {
          case "all":
            return [...events];
          case "since":
            return events.filter((e) => e.timestamp >= q.timestamp);
          case "byScope": {
            let filtered = events.filter((e) => e.scope === q.scope);
            if ("since" in q && q.since) {
              filtered = filtered.filter((e) => e.timestamp >= q.since);
            }
            return filtered;
          }
          case "byCorrelation":
            return [...(index.byCorrelationId.get(q.correlationId) ?? [])];
          case "byIntent":
            return [...(index.byIntentId.get(q.intentId) ?? [])];
        }
      });

    const service: EventStoreService = {
      fetch,

      append: (newEvents) =>
        SubscriptionRef.update(length, () => {
          for (const event of newEvents) {
            if (positions.has(event.eventId)) continue;
            events.push(event);
            positions.set(event.eventId, events.length);
            indexEvent(event, index);
          }
          return events.length;
        }),

      subscribe: (scope, after) =>
        Stream.suspend(() => {
          let offset = after ? positions.get(after) ?? 0 : 0;
          // changes includes the current length, covering the gap after fetch.
          return SubscriptionRef.changes(length).pipe(
            Stream.map((end) => {
              const chunk = events.slice(offset, end);
              offset = end;
              return chunk.filter((event) => event.scope === scope);
            }),
            Stream.filter((chunk) => chunk.length > 0),
          );
        }),
    };

    return service;
  }),
);
