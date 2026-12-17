import { Context, Effect, Layer, type Option, Stream } from "effect";
import type { BrowserConfigId, ThreadId } from "$/core/branded.ts";
import { makeInjector, makeProjection } from "$/projections/mod.ts";
import { EventStoreTag } from "$/store/mod.ts";
import type { PlatformDefinition, PlatformTypes } from "./mod.ts";

export interface PlatformService<P extends PlatformTypes, Actions> {
  readonly scope: P["event"]["scope"];
  readonly identity: P["account"]["id"]["__scope"];
  readonly participantId: P["account"]["id"];
  readonly inbox: Effect.Effect<P["inbox"]>;
  readonly thread: (id: ThreadId) => Effect.Effect<Option.Option<P["thread"]>>;
  readonly browsers: Effect.Effect<readonly P["browser"][]>;
  readonly contact: (
    id: P["account"]["id"],
  ) => Effect.Effect<Option.Option<P["contact"]>>;
  readonly actions: Actions;
}

/** Fold one platform log and follow it for the lifetime of the layer. */
const makePlatformState = <P extends PlatformTypes>(
  { scope, behavior, eventSchema }: PlatformDefinition<P>,
) =>
  Effect.gen(function* () {
    const store = yield* EventStoreTag;
    const projection = makeProjection(store, scope, eventSchema);
    const apply = (state: P["state"], events: readonly P["event"][]) => {
      for (const event of events) behavior.applyEvent(state, event);
    };
    const replay = (since?: string) =>
      Effect.gen(function* () {
        const state = behavior.emptyState();
        const events = yield* projection.query(since);
        apply(state, events);
        return { state, after: events.at(-1)?.eventId };
      });

    const live = yield* replay();
    yield* projection.subscribe(live.after).pipe(
      Stream.runForEach((events) => Effect.sync(() => apply(live.state, events))),
      Effect.forkScoped({ startImmediately: true }),
    );

    return {
      scope,
      injectorFor: (account: P["account"]) =>
        makeInjector(store, scope, eventSchema, account.id),
      views: (account: P["account"], since?: string) =>
        Effect.gen(function* () {
          // A time-filtered HTTP read is an isolated historical fold.
          const { state } = since ? yield* replay(since) : live;
          return {
            inbox: () => behavior.materializeInbox(state, account.id),
            thread: (id: ThreadId) =>
              behavior.materializeThread(state, account.id, id),
            browsers: (running: ReadonlySet<BrowserConfigId>) =>
              behavior.materializeBrowsers(state, account, running),
            contact: (id: P["account"]["id"]) =>
              behavior.materializeContact?.(state, account.id, id),
          };
        }),
    };
  });

export type PlatformState<P extends PlatformTypes> =
  Effect.Success<ReturnType<typeof makePlatformState<P>>>;

/** Define once so all account layers in a deployment share this layer instance. */
export const definePlatform = <P extends PlatformTypes>(
  definition: PlatformDefinition<P>,
) => {
  const State = Context.Service<PlatformState<P>>(`${definition.scope}/State`);
  const stateLayer = Layer.effect(State, makePlatformState(definition));
  return { ...definition, State, stateLayer };
};

export type Platform<P extends PlatformTypes> = ReturnType<typeof definePlatform<P>>;
