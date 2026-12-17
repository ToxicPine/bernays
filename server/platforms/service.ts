import { Context, Effect, Latch, Layer, type Option, Schedule, Stream } from "effect";
import type { BrowserConfigId, ThreadId } from "$/core/branded.ts";
import { type AccountInjector, makeInjector, makeProjection } from "$/projections/mod.ts";
import { EventStoreTag } from "$/store/mod.ts";
import type { ExecuteError, PlatformDefinition, PlatformTypes } from "./mod.ts";

export interface PlatformService<P extends PlatformTypes, Actions> {
  readonly scope: P["event"]["scope"];
  readonly identity: P["account"]["id"]["__scope"];
  readonly participantId: P["account"]["id"];
  readonly inbox: Effect.Effect<P["inbox"]>;
  readonly thread: (id: ThreadId) => Effect.Effect<Option.Option<P["thread"]>>;
  readonly preferBrowser: (id?: BrowserConfigId) => Effect.Effect<void, ExecuteError>;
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
    const injector = makeInjector(store, scope, eventSchema);
    const projection = makeProjection(store, scope, eventSchema);
    const apply = (state: P["state"], events: readonly P["event"][]) => {
      for (const event of events) behavior.applyEvent(state, event);
    };
    const replay = Effect.gen(function* () {
      const state = behavior.emptyState();
      const events = yield* projection.query();
      apply(state, events);
      return { state, after: events.at(-1)?.eventId };
    });

    const ready = yield* Latch.make(true);
    let live: Effect.Success<typeof replay> | undefined = yield* replay;
    yield* Effect.gen(function* () {
      const current = live ??= yield* replay;
      yield* ready.open;
      yield* projection.subscribe(current.after).pipe(
        Stream.runForEach((events) => Effect.sync(() => apply(current.state, events))),
      );
      return yield* Effect.die(new Error("Platform subscription ended"));
    }).pipe(
      Effect.sandbox,
      Effect.tapError((cause) => {
        // A reducer may have partially mutated the graph. Never serve or resume it.
        ready.closeUnsafe();
        live = undefined;
        return Effect.logError("Rebuilding platform state", { scope }, cause);
      }),
      Effect.retry(Schedule.min([
        Schedule.exponential("1 second"),
        Schedule.spaced("1 minute"),
      ])),
      Effect.forkScoped({ startImmediately: true }),
    );

    // Check again after waking in case another batch failed before this reader ran.
    const read = <A>(materialize: (state: P["state"]) => A): Effect.Effect<A> =>
      Effect.suspend(() => live
        ? Effect.succeed(materialize(live.state))
        : Effect.andThen(ready.await, () => read(materialize))
      );

    return {
      scope,
      submit: injector.submit,
      injectorFor: (account: P["account"]): AccountInjector<P["event"]> => ({
        scope,
        append: (event) => Effect.asVoid(injector.submit({ ...event, accountId: account.id })),
      }),
      views: (account: P["account"], since?: string) => ({
        inbox: read((state) => behavior.materializeInbox(state, account.id, since)),
        thread: (id: ThreadId) =>
          read((state) => behavior.materializeThread(state, account.id, id, since)),
        browsers: (running: ReadonlySet<BrowserConfigId>) =>
          read((state) => behavior.materializeBrowsers(state, account, running)),
        contact: (id: P["account"]["id"]) =>
          read((state) => behavior.materializeContact?.(state, account.id, id)),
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
