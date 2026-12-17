import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Stream } from "effect";
import { EventStoreInMemory, EventStoreTag } from "@bernays/server/store";
import { LinkedInEventSchema } from "@bernays/plugins/linkedin";

test("resume after replay includes backdated and equal-time appends exactly once", async () => {
  const event = (day: number) => LinkedInEventSchema.parse({
    scope: "linkedin", type: "ConnectionRequestSent", accountId: "linkedin:alice",
    targetUserId: "bob", timestamp: new Date(Date.UTC(2026, 0, day)).toISOString(),
  });
  const first = event(2);
  const older = event(1);
  const same = event(2);
  await Effect.runPromise(Effect.gen(function* () {
    const store = yield* EventStoreTag;
    yield* store.append([first]);
    const replay = yield* store.fetch({ type: "byScope", scope: first.scope });
    // These commits land between the initial fetch and subscription.
    yield* store.append([older, same, older]);
    const batches = yield* store.subscribe(first.scope, replay.at(-1)?.eventId)
      .pipe(Stream.take(1), Stream.runCollect);
    assert.deepEqual(batches.flat(), [older, same]);
    assert.deepEqual(yield* store.fetch(), [first, older, same]);
  }).pipe(Effect.provide(EventStoreInMemory), Effect.timeout("2 seconds")));
});
