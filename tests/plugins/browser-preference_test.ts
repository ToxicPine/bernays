import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";
import { BrowserConfigId, ParticipantId, ThreadId } from "@bernays/server/core";
import { BrowserPool, browserError } from "@bernays/server/browsers";
import { EventStoreInMemory } from "@bernays/server/store";
import { makePlatformLayer } from "@bernays/server/runtime";
import { linkedInPlatform, LinkedInPlatform, makeLinkedInActions } from "@bernays/plugins/linkedin";
import { workerBrowserLayer } from "../../agents/src/browser-layer.ts";

const desktop = BrowserConfigId("desktop");
const mobile = BrowserConfigId("mobile");

test("default changes at execution time and per-action overrides leave it intact", async () => {
  const attempted: BrowserConfigId[] = [];
  const browsers = workerBrowserLayer(() => ({
    launch: (id) => Effect.gen(function* () {
      attempted.push(id);
      return yield* Effect.fail(browserError("LaunchFailed", "offline test"));
    }),
    isRunning: () => Effect.succeed(false),
    getSession: () => Effect.die("unexpected existing session"),
    stop: () => Effect.void,
  }));
  const layer = makePlatformLayer(LinkedInPlatform, {
    platform: linkedInPlatform,
    account: {
      id: ParticipantId("linkedin", "alice"),
      browserBindings: [desktop, mobile].map((configId) => ({ configId, metadata: {} })),
    },
    actions: makeLinkedInActions,
  }).pipe(Layer.provide(Layer.merge(browsers, linkedInPlatform.stateLayer)),
    Layer.provide(EventStoreInMemory));
  await Effect.runPromise(Effect.gen(function* () {
    const platform = yield* LinkedInPlatform;
    const send = (preferConfigId?: BrowserConfigId) =>
      Effect.flip(platform.actions.sendMessage({ preferConfigId })(ThreadId("t"), "test"));
    const action = send();
    yield* action;
    yield* platform.preferBrowser(mobile);
    yield* action;
    yield* send(desktop);
    yield* Effect.flip(platform.preferBrowser(BrowserConfigId("unbound")));
    yield* send(BrowserConfigId("unbound"));
    yield* action;
    yield* platform.preferBrowser();
    yield* action;
    assert.deepEqual(attempted, [desktop, mobile, desktop, mobile, desktop]);
  }).pipe(Effect.provide(layer)));
});

test("concurrent uses share a launch and shutdown releases every owned session", async () => {
  const running = new Set<BrowserConfigId>();
  const launches: BrowserConfigId[] = [];
  const browsers = workerBrowserLayer(() => ({
    launch: (configId) => Effect.gen(function* () {
      launches.push(configId);
      yield* Effect.yieldNow;
      running.add(configId);
      return { configId, cdpUrl: "mock" };
    }),
    isRunning: (id) => Effect.sync(() => running.has(id)),
    getSession: (configId) => Effect.succeed({ configId, cdpUrl: "mock" }),
    stop: (id) => Effect.sync(() => { running.delete(id); }),
  }));
  await Effect.runPromise(Effect.gen(function* () {
    const pool = yield* BrowserPool;
    yield* Effect.all([pool.getSession(mobile), pool.getSession(mobile)], { concurrency: 2 });
    yield* pool.getSession(desktop);
    assert.deepEqual(launches, [mobile, desktop]);
  }).pipe(Effect.provide(browsers)));
  assert.equal(running.size, 0);
});
