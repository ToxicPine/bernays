import { Effect, Layer, Semaphore } from "effect";
import { BrowserPool, type BrowserPoolService } from "@bernays/server/browsers";
import type { BrowserConfigId } from "@bernays/server/core";

/** Own sessions for the worker lifetime. Concurrent first uses share one launch. */
export const workerBrowserLayer = (create: () => BrowserPoolService) =>
  Layer.effect(BrowserPool, Effect.gen(function* () {
    const pool = create();
    const locks = new Map<BrowserConfigId, Semaphore.Semaphore>();
    const lockFor = (id: BrowserConfigId) => {
      let lock = locks.get(id);
      if (!lock) {
        lock = Semaphore.makeUnsafe(1);
        locks.set(id, lock);
      }
      return lock;
    };
    const owned = new Set<BrowserConfigId>();
    yield* Effect.addFinalizer(() => Effect.forEach(
      owned,
      (id) => pool.stop(id).pipe(Effect.catch((error) =>
        Effect.logError("Failed to release browser", { id, error })
      )),
      { discard: true },
    ));
    const session = (id: BrowserConfigId) => lockFor(id).withPermit(
      Effect.gen(function* () {
        if (yield* pool.isRunning(id)) return yield* pool.getSession(id);
        return yield* pool.launch(id).pipe(
          Effect.tap(() => Effect.sync(() => owned.add(id))),
          Effect.uninterruptible,
        );
      }),
    );
    return { ...pool, launch: session, getSession: session };
  }));
