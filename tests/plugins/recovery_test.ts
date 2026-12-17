import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Fiber, Latch, Layer, Option } from "effect";
import { ParticipantId } from "@bernays/server/core";
import { definePlatform } from "@bernays/server/platforms";
import { EventStoreInMemory, EventStoreTag } from "@bernays/server/store";
import {
  linkedInPlatform, linkedInBehavior, LinkedInConnectionRequestSentSchema, type LinkedInTypes,
} from "@bernays/plugins/linkedin";
import { bindPlatform } from "../../api/src/context.ts";
import { viewsRoutes } from "../../api/src/routes/views.ts";

const account = { id: ParticipantId("linkedin", "alice"), browserBindings: [] };
const accounts = {
  get: (id: string) => Effect.succeed(id === account.id ? Option.some(account) : Option.none()),
  list: () => Effect.succeed([account]),
};
const invite = {
  scope: "linkedin", type: "ConnectionRequestSent", targetUserId: "bob",
};

test("HTTP and worker writes validate owners and share one log", async () => {
  await Effect.runPromise(Effect.gen(function* () {
    const state = yield* linkedInPlatform.State;
    const api = bindPlatform(linkedInPlatform, state, accounts);
    const store = yield* EventStoreTag;
    for (const invalid of [invite, { ...invite, accountId: "linkedin:unknown" }]) {
      assert.equal((yield* Effect.flip(api.submit(invalid))).code, "ValidationFailed");
    }
    yield* api.submit({ ...invite, accountId: account.id });
    const receipt = LinkedInConnectionRequestSentSchema.parse(invite);
    yield* state.injectorFor(account).append(receipt);
    const events = (yield* store.fetch()).map((e) => linkedInPlatform.eventSchema.parse(e));
    assert.deepEqual(events.map((e) => "accountId" in e && e.accountId), [account.id, account.id]);
  }).pipe(Effect.provide(linkedInPlatform.stateLayer.pipe(Layer.provideMerge(EventStoreInMemory)))));
});

test("worker waits through failed replay, HTTP times out, clean replay resumes", async () => {
  const failed = Latch.makeUnsafe();
  let attempts = 0;
  const platform = definePlatform<LinkedInTypes>({
    ...linkedInPlatform,
    behavior: {
      ...linkedInBehavior,
      applyEvent(state, event) {
        linkedInBehavior.applyEvent(state, event);
        // Mutate before failing both the live batch and the first replay.
        if (++attempts <= 2) {
          failed.openUnsafe();
          throw new Error("simulated reducer failure");
        }
      },
    },
  });
  await Effect.runPromise(Effect.gen(function* () {
    const state = yield* platform.State;
    const api = bindPlatform(platform, state, accounts);
    const app = viewsRoutes({ platforms: new Map([[platform.scope, api]]) });
    const path = "/linkedin/accounts/alice/inbox";
    const inbox = state.views(account).inbox;
    assert.equal((yield* inbox).weeklyInvitesRemaining, 100);
    yield* api.submit({ ...invite, accountId: account.id });
    yield* failed.await;
    yield* Effect.yieldNow;
    const reader = yield* Effect.forkChild(inbox);
    const response = yield* Effect.promise(async () => app.request(path));
    assert.equal(response.status, 503);
    assert.equal(reader.pollUnsafe(), undefined);
    assert.equal((yield* Fiber.join(reader)).weeklyInvitesRemaining, 99);
    assert.equal(attempts, 3);
    assert.equal((yield* Effect.promise(async () => app.request(path))).status, 200);
    yield* api.submit({ ...invite, accountId: account.id, targetUserId: "carol" });
    yield* Effect.yieldNow;
    assert.equal((yield* inbox).weeklyInvitesRemaining, 98);
  }).pipe(
    Effect.provide(platform.stateLayer.pipe(Layer.provide(EventStoreInMemory))),
    Effect.timeout("6 seconds"),
  ));
}, 8000);
