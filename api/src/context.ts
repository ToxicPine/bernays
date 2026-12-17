import { Effect, Layer, ManagedRuntime, Option } from "effect";
import {
  type ConfigStoreService,
  createPostgresConfigStore,
  EventStorePostgres,
  type EventStoreService,
  EventStoreTag,
} from "@bernays/server/store";
import type { PlatformDefinition, PlatformState, PlatformTypes } from "@bernays/server/platforms";
import { createInjectorError, makeProjection, type Projection } from "@bernays/server/projections";
import { BRIEFING_SCOPE, ParticipantId, participantIdSchema, type Scope } from "@bernays/server/core";
import { type BriefingEvent, BriefingEventSchema } from "@bernays/server/events";
import {
  createPostgresLinkedInAccountStore,
  linkedInPlatform,
} from "@bernays/plugins/linkedin";

/** Bind the concrete plugin types before placing platforms in a common map. */
export const bindPlatform = <P extends PlatformTypes>(
  platform: PlatformDefinition<P>,
  state: PlatformState<P>,
  accounts: {
    get: (id: P["account"]["id"]) => Effect.Effect<Option.Option<P["account"]>>;
    list: () => Effect.Effect<readonly P["account"][]>;
  },
) => {
  const { scope, identity } = platform;
  const participant = participantIdSchema(identity);
  const get = (id: string) => accounts.get(ParticipantId(identity, id));
  return {
    scope,
    get,
    list: accounts.list,
    submit: (payload: unknown) =>
      state.submit(payload, (event) => Effect.gen(function* () {
        // The platform schema decides which events require an owner.
        if (!("accountId" in event)) return;
        const id = participant.safeParse(event.accountId);
        if (!id.success || Option.isNone(yield* accounts.get(id.data))) {
          return yield* Effect.fail(
            createInjectorError("ValidationFailed", "A registered accountId is required"),
          );
        }
      })),
    views: (id: string, since?: string) =>
      Effect.gen(function* () {
        const account = yield* get(id);
        if (Option.isNone(account)) return;
        const views = yield* state.views(account.value, since);
        return {
          inbox: views.inbox,
          thread: views.thread,
          browsers: () => views.browsers(new Set()),
          contact: (rawId: string) => views.contact(ParticipantId(identity, rawId)),
        };
      }),
  };
};

export interface ServerContext {
  readonly eventStore: EventStoreService;
  readonly configStore: ConfigStoreService;
  readonly platforms: ReadonlyMap<Scope, ReturnType<typeof bindPlatform>>;
  readonly briefings: Projection<BriefingEvent>;
}

export interface ServerConfig {
  readonly databaseUrl: string;
}

export const createServerContext = async (
  { databaseUrl }: ServerConfig,
): Promise<ServerContext> => {
  const runtime = ManagedRuntime.make(
    linkedInPlatform.stateLayer.pipe(Layer.provideMerge(EventStorePostgres({ databaseUrl }))),
  );
  const eventStore = await runtime.runPromise(EventStoreTag);
  const configStore = await createPostgresConfigStore({ connectionString: databaseUrl });
  const accounts = await createPostgresLinkedInAccountStore({ connectionString: databaseUrl });
  const state = await runtime.runPromise(linkedInPlatform.State);
  const linkedin = bindPlatform(linkedInPlatform, state, accounts);
  return {
    eventStore,
    configStore,
    platforms: new Map([[linkedin.scope, linkedin]]),
    briefings: makeProjection(eventStore, BRIEFING_SCOPE, BriefingEventSchema),
  };
};
