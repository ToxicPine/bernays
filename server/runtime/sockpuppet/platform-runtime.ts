import { type Context, Effect, Layer, Option } from "effect";
import { BrowserPool, type BrowserPoolService } from "$/browsers/mod.ts";
import type { AccountInjector } from "$/projections/mod.ts";
import type {
  Platform,
  PlatformService,
  PlatformTypes,
} from "$/platforms/mod.ts";

export interface PlatformDependencies<P extends PlatformTypes> {
  readonly account: P["account"];
  readonly pool: BrowserPoolService;
  readonly injector: AccountInjector<P["event"]>;
}

/** Only the platform service escapes the layer. Actions capture their dependencies. */
export const makePlatformLayer = <Id, P extends PlatformTypes, Actions, R = never>(
  tag: Context.Service<Id, PlatformService<P, Actions>>,
  config: {
    readonly platform: Platform<P>;
    readonly account: P["account"];
    readonly actions: (deps: PlatformDependencies<P>) => NoInfer<Actions>;
    readonly sync?: (deps: PlatformDependencies<P>) => Effect.Effect<never, never, R>;
  },
) =>
  Layer.effect(tag, Effect.gen(function* () {
    const { platform, account } = config;
    const { scope, identity } = platform;
    const pool = yield* BrowserPool;
    const state = yield* platform.State;
    const views = yield* state.views(account);
    const deps = { account, pool, injector: state.injectorFor(account) };

    if (config.sync) yield* Effect.forkScoped(config.sync(deps));

    return {
      scope,
      identity,
      participantId: account.id,
      inbox: Effect.sync(views.inbox),
      thread: (id) => Effect.sync(() => Option.fromNullishOr(views.thread(id))),
      contact: (id) => Effect.sync(() => Option.fromNullishOr(views.contact(id))),
      browsers: Effect.gen(function* () {
        const running = yield* Effect.filter(
          account.browserBindings,
          (binding) => pool.isRunning(binding.configId),
        );
        return views.browsers(new Set(running.map((binding) => binding.configId)));
      }),
      actions: config.actions(deps),
    } satisfies PlatformService<P, Actions>;
  }));
