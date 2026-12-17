// tests/e2e/messageboard_test.ts
// E2E test: full bernays machinery via an in-process JSON message board.
//
// Chain exercised:
//   EventStoreInMemory (PubSub) → Injection → Projection (subscribe) →
//   background fiber fold → Ref<PluginState> → materialize → Sockpuppet
//   + Journal for decision memory
//   + local Playwright browser (CDP) with page.route interception

import { test } from "bun:test";
import { step } from "../lib/step.ts";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { Effect, Layer, Option } from "effect";
import { BrowserConfigId, ParticipantId, ThreadId } from "@bernays/server/core";
import {
  EventStoreInMemory,
  EventStoreTag,
  type StorableEvent,
} from "@bernays/server/store";
import {
  browserError,
  BrowserPool,
  BrowserPoolLive,
  type BrowserPoolService,
} from "@bernays/server/browsers";
import {
  Journal,
  type JournalEntry,
  makeJournalLayer,
  makeJournalScope,
} from "@bernays/server/runtime";
import { createBoard } from "../lib/board.ts";
import {
  makeMessageBoardActions,
  makeMessageBoardPlatformLayer,
  MESSAGEBOARD_SCOPE,
  MessageBoardEventSchema,
  MessageBoardPlatform,
} from "../plugins/messageboard/mod.ts";
import type { MessageBoardAccount } from "../plugins/messageboard/mod.ts";

// =============================================================================
// Constants
// =============================================================================

const BOARD_URL = "https://board.test";
const BOARD_API_KEY = "test-key";
const CONFIG_ID = BrowserConfigId("test-browser-1");

const BOT_ACCOUNT: MessageBoardAccount = {
  id: ParticipantId("messageboard", "bot"),
  browserBindings: [{ configId: CONFIG_ID, metadata: {} }],
};

// Stub pool — the test manages the browser directly so the pool is never
// asked to launch anything. Satisfies the BrowserPool dependency in
// makePlatformService (used for materializeBrowsers).
const stubPool: BrowserPoolService = {
  launch: (_id) => Effect.fail(browserError("NotFound", "stub")),
  stop: (_id) => Effect.void,
  isRunning: (_id) => Effect.succeed(false),
  getSession: (_id) => Effect.fail(browserError("NotRunning", "stub")),
};

// Base layer stack shared by both Effect.runPromise calls in this test.
// EventStoreInMemory is provided via Layer.provideMerge (provides AND re-exports EventStoreTag).
// Note: Platform injection/projection and Journal layers are created internally
// by makePlatformLayer and makeJournalLayer respectively.
const baseLayers = BrowserPoolLive(stubPool).pipe(
  Layer.provideMerge(EventStoreInMemory),
);

// =============================================================================
// Test
// =============================================================================

test("messageboard: subscription is ready when the platform layer opens", async () => {
  const layer = makeMessageBoardPlatformLayer(BOT_ACCOUNT, {
    readMessages: () => () => Effect.void,
    postMessage: () => () => Effect.die("unexpected post"),
  }).pipe(Layer.provideMerge(baseLayers));

  await Effect.runPromise(Effect.gen(function* () {
    const platform = yield* MessageBoardPlatform;
    const store = yield* EventStoreTag;
    yield* store.append([MessageBoardEventSchema.parse({
      kind: "anchor",
      scope: MESSAGEBOARD_SCOPE,
      type: "AnchorMessageObserved",
      eventId: crypto.randomUUID(),
      correlationId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      canonicalId: "first",
      senderId: "messageboard:alice",
      content: "Hello",
      anchor: { boardMessageId: "first" },
    })]);
    yield* Effect.yieldNow;
    assert.deepEqual(Object.keys((yield* platform.inbox).byThreadId), ["first"]);
  }).pipe(Effect.provide(layer)));
});

test(
  "messageboard: e2e sockpuppet with reactive state",
  async () => {
    const boardHandler = createBoard(BOARD_API_KEY);

    let page: import("playwright").Page | null = null;
    let browserCleanup: (() => Promise<void>) | null = null;

    // ── Step 1: seed messages on the board ────────────────────────────────

    await step("seed messages on the board", async () => {
      const seedRes = await boardHandler(
        new Request(`${BOARD_URL}/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${BOARD_API_KEY}`,
          },
          body: JSON.stringify({ author: "human-alice", content: "Hello?" }),
        }),
      );
      assert.deepEqual(seedRes.status, 201);
      const msg = await seedRes.json() as { author: string; content: string };
      assert.deepEqual(msg.author, "human-alice");
      assert.deepEqual(msg.content, "Hello?");
    });

    // ── Step 2: launch browser and wire routes ────────────────────────────

    await step("launch browser and wire routes", async () => {
      const executablePath = Bun.env.PLAYWRIGHT_LAUNCH_OPTIONS_EXECUTABLE_PATH;
      const browser = await chromium.launch({
        headless: true,
        ...(executablePath && { executablePath }),
      });
      const context = await browser.newContext();
      page = await context.newPage();

      // Bridge: browser fetch → in-process board handler
      await page.route(`${BOARD_URL}/**`, async (route) => {
        const pw = route.request();
        const req = new Request(pw.url(), {
          method: pw.method(),
          headers: pw.headers() as Record<string, string>,
          body: pw.postData() ?? undefined,
        });
        const res = await boardHandler(req);
        await route.fulfill({
          status: res.status,
          headers: Object.fromEntries(res.headers.entries()),
          body: await res.text(),
        });
      });

      browserCleanup = async () => {
        await page?.close().catch(() => {});
        await browser.close().catch(() => {});
      };
    });

    // ── Step 3: run sockpuppet ─────────────────────────────────────────────

    let sockpuppetResult: {
      initialThreadCount: number;
      updatedThreadCount: number;
      journalEntries: readonly JournalEntry[];
      messageboardEvents: StorableEvent[];
      journalEvents: StorableEvent[];
    } | null = null;

    await step("run sockpuppet", async () => {
      if (!page) throw new Error("page not initialised");

      // Create actions (injector is obtained from Effect context when actions execute)
      // and platform layer (which creates injection/projection internally).
      const program = Effect.gen(function* () {
        const eventStore = yield* EventStoreTag;
        const actions = makeMessageBoardActions({
          page: page!,
          account: BOT_ACCOUNT,
        });

        const platformLayer = makeMessageBoardPlatformLayer(
          BOT_ACCOUNT,
          actions,
        );
        const journalLayer = makeJournalLayer(BOT_ACCOUNT.id);

        const innerResult = yield* Effect.provide(
          Effect.gen(function* () {
            const platform = yield* MessageBoardPlatform;
            const journal = yield* Journal;

            // Initial inbox — empty, no events in the store yet
            const initialInbox = yield* platform.inbox;
            const initialThreadCount =
              Object.keys(initialInbox.byThreadId).length;

            // Read from board via CDP + route interception →
            // injects AnchorMessageObserved events into the store
            yield* platform.actions.readMessages()();

            // Yield to let the background fiber process the PubSub message
            yield* Effect.sleep(50);

            // Inbox should now reflect the injected events
            const updatedInbox = yield* platform.inbox;
            const updatedThreadCount =
              Object.keys(updatedInbox.byThreadId).length;

            // Reply to each thread the bot hasn't sent to
            for (
              const [threadId, _meta] of Object.entries(updatedInbox.byThreadId)
            ) {
              const thread = yield* platform.thread(ThreadId(threadId));
              if (Option.isNone(thread)) continue;

              const lastMsg = thread.value.messages.at(-1);
              if (!lastMsg || lastMsg.senderId === BOT_ACCOUNT.id) continue;

              yield* platform.actions.postMessage()(
                `Reply from bot at ${new Date().toISOString()}`,
              );

              yield* journal.record({ kind: "replied", threadId });
            }

            const entries = yield* journal.entries();

            return {
              initialThreadCount,
              updatedThreadCount,
              journalEntries: entries,
            };
          }),
          Layer.merge(platformLayer, journalLayer),
        );

        // Query the event store directly to verify events
        const allEvents = yield* eventStore.fetch({ type: "all" });
        const messageboardEvents = allEvents.filter(
          (e) => e.scope === MESSAGEBOARD_SCOPE,
        );
        const journalScope = makeJournalScope(BOT_ACCOUNT.id);
        const journalEvents = allEvents.filter(
          (e) => e.scope === journalScope,
        );

        return {
          ...innerResult,
          messageboardEvents: [...messageboardEvents],
          journalEvents: [...journalEvents],
        };
      });

      sockpuppetResult = await Effect.runPromise(
        Effect.provide(program, baseLayers),
      );
    });

    // ── Step 4: assertions ────────────────────────────────────────────────

    await step("verify reactive pipeline: inbox updated after inject", () => {
      if (!sockpuppetResult) throw new Error("sockpuppet did not run");
      assert.deepEqual(sockpuppetResult.initialThreadCount, 0);
      assert(sockpuppetResult.updatedThreadCount > 0);
    });

    await step("verify messageboard events in store", () => {
      if (!sockpuppetResult) throw new Error("sockpuppet did not run");
      const events = sockpuppetResult.messageboardEvents;

      // Should have AnchorMessageObserved (from readMessages) and MessageSent (from postMessage)
      assert(events.length > 0, "Should have messageboard events");

      const anchorEvents = events.filter((e) =>
        e.type === "AnchorMessageObserved"
      );
      const sentEvents = events.filter((e) => e.type === "MessageSent");

      assert(
        anchorEvents.length > 0,
        "Should have AnchorMessageObserved events",
      );
      assert(sentEvents.length > 0, "Should have MessageSent events");

      // Verify event structure
      for (const event of events) {
        assert.deepEqual(
          event.scope,
          MESSAGEBOARD_SCOPE,
          "Event scope should be messageboard",
        );
        assert(event.eventId != null, "Event should have eventId");
        assert.match(
          event.eventId,
          /^[0-9a-f-]{36}$/,
          "eventId should be UUID format",
        );
        assert(event.timestamp != null, "Event should have timestamp");
        // Timestamp should be ISO 8601 format
        assert.deepEqual(
          isNaN(Date.parse(event.timestamp)),
          false,
          "timestamp should be valid ISO date",
        );
      }
    });

    await step("verify journal events in store", () => {
      if (!sockpuppetResult) throw new Error("sockpuppet did not run");
      const events = sockpuppetResult.journalEvents;

      assert(events.length > 0, "Should have journal events");

      // Verify journal event structure - scope is per-participant
      const expectedScope = makeJournalScope(BOT_ACCOUNT.id);
      for (const event of events) {
        assert.deepEqual(
          event.scope,
          expectedScope,
          `Journal event scope should be '${expectedScope}'`,
        );
        assert(event.eventId != null, "Journal event should have eventId");
        assert.match(
          event.eventId,
          /^[0-9a-f-]{36}$/,
          "eventId should be UUID format",
        );
        assert(event.timestamp != null, "Journal event should have timestamp");
      }
    });

    await step("verify journal entries have correct structure", () => {
      if (!sockpuppetResult) throw new Error("sockpuppet did not run");
      const entries = sockpuppetResult.journalEntries;

      assert(entries.length > 0, "Should have journal entries");

      // Verify journal entry structure (the typed entries returned by journal.entries())
      for (const entry of entries) {
        assert(entry.kind != null, "Journal entry should have kind");
        assert.deepEqual(
          entry.kind,
          "replied",
          "Journal entry kind should be 'replied'",
        );
        assert(entry.threadId != null, "Journal entry should have threadId");
        // Verify participantId is set (journals are filtered by this)
        assert.deepEqual(
          entry.participantId,
          BOT_ACCOUNT.id,
          "Journal entry should belong to the bot's participantId",
        );
      }
    });

    await step("verify bot reply visible on board", async () => {
      const res = await boardHandler(
        new Request(`${BOARD_URL}/messages`, {
          headers: { "Authorization": `Bearer ${BOARD_API_KEY}` },
        }),
      );
      assert.deepEqual(res.status, 200);
      const messages = await res.json() as Array<{ author: string }>;
      assert(messages.filter((m) => m.author === "bot").length > 0);
    });

    // ── Step 5: external inject, verify reactive state update ─────────────

    await step("inject event externally, verify state updates", async () => {
      if (!page) throw new Error("page not initialised");

      // Seed another message directly on the board
      await boardHandler(
        new Request(`${BOARD_URL}/messages`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${BOARD_API_KEY}`,
          },
          body: JSON.stringify({
            author: "human-bob",
            content: "Anyone else here?",
          }),
        }),
      );

      // Fresh layer stack — new in-memory store, reads all messages from board
      const readProgram = Effect.gen(function* () {
        const actions = makeMessageBoardActions({
          page: page!,
          account: BOT_ACCOUNT,
        });
        const platformLayer = makeMessageBoardPlatformLayer(
          BOT_ACCOUNT,
          actions,
        );

        return yield* Effect.provide(
          Effect.gen(function* () {
            const platform = yield* MessageBoardPlatform;
            yield* platform.actions.readMessages()();
            yield* Effect.sleep(50);
            const inbox = yield* platform.inbox;
            return Object.keys(inbox.byThreadId).length;
          }),
          platformLayer,
        );
      });

      const threadCount = await Effect.runPromise(
        Effect.provide(readProgram, baseLayers),
      );

      // Board has: "Hello?", bot reply, "Anyone else here?" → ≥ 1 thread
      assert(threadCount > 0);
    });

    // ── Teardown ──────────────────────────────────────────────────────────

    await step("stop browser", async () => {
      await browserCleanup?.();
      browserCleanup = null;
      page = null;
    });
  },
  30_000,
);
