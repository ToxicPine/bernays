// store/postgres.ts
// Postgres-backed EventStore implementation (Managed Postgres / SaaS Postgres)
//
// Notes:
// - Auto-creates the table + indexes on startup (idempotent)
// - Deduplication is enforced via PRIMARY KEY (event_id) + ON CONFLICT DO NOTHING
// - Stores full event JSON in a jsonb `payload` column, plus common index fields

import postgres from "postgres";
import { Duration, Effect, Layer, Schedule, Stream } from "effect";
import {
  createEventStoreError,
  type EventStoreError,
  type EventStoreQuery,
  type EventStoreService,
  EventStoreTag,
  type StorableEvent,
  StorableEventSchema,
} from "./types.ts";
import { getCorrelationId, getIntentId } from "./utils.ts";

export interface PostgresEventStoreOptions {
  readonly databaseUrl: string;
  readonly schema?: string;
  readonly table?: string;
  readonly maxConnections?: number;
}

const Identifier = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const assertIdentifier = (value: string, label: string): void => {
  if (!Identifier.test(value)) {
    throw new Error(
      `Invalid ${label} '${value}'. Only letters, digits, and '_' are allowed, and it cannot start with a digit.`,
    );
  }
};

const qualifiedTable = (schema: string, table: string): string => {
  assertIdentifier(schema, "schema");
  assertIdentifier(table, "table");
  return `"${schema}"."${table}"`;
};

const ensureSchema = async (
  sql: postgres.Sql,
  schema: string,
): Promise<void> => {
  if (schema === "public") return;
  assertIdentifier(schema, "schema");
  await sql.unsafe(`create schema if not exists "${schema}"`);
};

const ensureSetup = async (
  sql: postgres.Sql,
  schema: string,
  table: string,
): Promise<void> => {
  await ensureSchema(sql, schema);

  const qt = qualifiedTable(schema, table);

  await sql.unsafe(`
    create table if not exists ${qt} (
      event_id uuid primary key,
      position bigint not null unique,
      ts timestamptz not null,
      scope text not null,
      type text not null,
      correlation_id uuid null,
      intent_id uuid null,
      payload jsonb not null
    )
  `);

  // Preserve the previous replay order when upgrading an existing log.
  const columns = await sql`
    select 1 from information_schema.columns
    where table_schema = ${schema} and table_name = ${table} and column_name = 'position'
  `;
  if (!columns.length) {
    await sql.begin(async (tx) => {
      await tx.unsafe(`alter table ${qt} add column if not exists position bigint`);
      await tx.unsafe(`
        with legacy as (
          select event_id, row_number() over (order by ts, event_id) as position
          from ${qt} where position is null
        )
        update ${qt} e set position = legacy.position
        from legacy where e.event_id = legacy.event_id
      `);
      await tx.unsafe(`alter table ${qt} alter column position set not null`);
      await tx.unsafe(
        `create unique index if not exists ${table}_position_idx on ${qt} (position)`,
      );
    });
  }

  await sql.unsafe(`create index if not exists ${table}_ts_idx on ${qt} (ts)`);
  await sql.unsafe(
    `create index if not exists ${table}_scope_position_idx on ${qt} (scope, position)`,
  );
  await sql.unsafe(
    `create index if not exists ${table}_type_ts_idx on ${qt} (type, ts)`,
  );
  await sql.unsafe(
    `create index if not exists ${table}_corr_ts_idx on ${qt} (correlation_id, ts)`,
  );
  await sql.unsafe(
    `create index if not exists ${table}_intent_ts_idx on ${qt} (intent_id, ts)`,
  );
};

const payloadsFromRows = (rows: unknown): StorableEvent[] => {
  if (!Array.isArray(rows)) return [];
  const out: StorableEvent[] = [];
  for (const row of rows) {
    if (row && typeof row === "object" && "payload" in row) {
      const payload = (row as { payload: unknown }).payload;
      const parsed = StorableEventSchema.safeParse(payload);
      if (parsed.success) {
        out.push(payload as StorableEvent);
      }
    }
  }
  return out;
};

export const EventStorePostgres = (
  options: PostgresEventStoreOptions & {
    /** Poll interval for subscribe. Default: 1 second. */
    readonly pollInterval?: Duration.Input;
  },
): Layer.Layer<EventStoreTag> =>
  Layer.effect(
    EventStoreTag,
    Effect.gen(function* () {
      const {
        databaseUrl,
        schema = "public",
        table = "events",
        maxConnections = 5,
      } = options;
      const qt = qualifiedTable(schema, table);
      const interval = options.pollInterval ?? Duration.seconds(1);

      const sql = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            const client = postgres(databaseUrl, {
              max: maxConnections,
              onnotice: () => {},
            });
            try {
              await ensureSetup(client, schema, table);
              return client;
            } catch (error) {
              await client.end();
              throw error;
            }
          },
          catch: (err) =>
            createEventStoreError(
              "ConnectionError",
              "Failed to connect to Postgres",
              err,
            ),
        }).pipe(Effect.orDie),
        (client) =>
          Effect.promise(() => client.end({ timeout: 5 }).catch(() => {})),
      );

      const fetch = (
        query?: EventStoreQuery,
      ): Effect.Effect<readonly StorableEvent[], EventStoreError> =>
        Effect.tryPromise({
          try: async () => {
            const q = query ?? { type: "all" as const };
            switch (q.type) {
              case "all": {
                const rows = await sql.unsafe(
                  `select payload from ${qt} order by position`,
                );
                return payloadsFromRows(rows);
              }
              case "since": {
                const rows = await sql.unsafe(
                  `select payload from ${qt} where ts >= $1 order by position`,
                  [q.timestamp],
                );
                return payloadsFromRows(rows);
              }
              case "byScope": {
                const sinceCond = "since" in q && q.since ? "and ts >= $2" : "";
                const params = "since" in q && q.since
                  ? [q.scope, q.since]
                  : [q.scope];
                const rows = await sql.unsafe(
                  `select payload from ${qt} where scope = $1 ${sinceCond} order by position`,
                  params,
                );
                return payloadsFromRows(rows);
              }
              case "byCorrelation": {
                const rows = await sql.unsafe(
                  `select payload from ${qt} where correlation_id = $1 order by position`,
                  [q.correlationId],
                );
                return payloadsFromRows(rows);
              }
              case "byIntent": {
                const rows = await sql.unsafe(
                  `select payload from ${qt} where intent_id = $1 order by position`,
                  [q.intentId],
                );
                return payloadsFromRows(rows);
              }
            }
          },
          catch: (err) =>
            createEventStoreError("QueryFailed", "Failed to fetch events", err),
        });

      const appendToStore = (
        events: readonly StorableEvent[],
      ): Effect.Effect<void, EventStoreError> =>
        Effect.tryPromise({
          try: async () => {
            if (!events.length) return;
            await sql.begin(async (tx) => {
              // Serialize position allocation through commit. A sequence alone
              // would let a later writer commit before an earlier position.
              await tx.unsafe(`lock table ${qt} in share row exclusive mode`);
              for (const event of events) {
                const correlationId = getCorrelationId(event);
                const intentId = getIntentId(event);
                await tx.unsafe(
                  `insert into ${qt}
                    (event_id, ts, scope, type, correlation_id, intent_id, payload, position)
                  select $1, $2, $3, $4, $5, $6, $7, coalesce(max(position), 0) + 1 from ${qt}
                  on conflict (event_id) do nothing`,
                  [
                    event.eventId,
                    event.timestamp,
                    event.scope,
                    event.type,
                    correlationId ?? null,
                    intentId ?? null,
                    event,
                  ],
                );
              }
            });
          },
          catch: (err) =>
            createEventStoreError(
              "AppendFailed",
              "Failed to append events",
              err,
            ),
        });

      const service: EventStoreService = {
        fetch,
        append: appendToStore,
        subscribe: (scope, after) =>
          Stream.suspend(() => {
            let cursor = after;
            const poll = Effect.tryPromise({
              try: async () => {
                const rows = await sql.unsafe(
                  `select event_id, payload from ${qt}
                   where scope = $1 and position > coalesce(
                     (select position from ${qt} where event_id = $2), 0
                   ) order by position`,
                  [scope, cursor ?? null],
                );
                const events = payloadsFromRows(rows);
                if (rows.length) cursor = rows[rows.length - 1].event_id;
                return events;
              },
              catch: (err) => createEventStoreError("QueryFailed", "Poll failed", err),
            }).pipe(
              Effect.tapError((err) => Effect.logWarning("EventStore poll failed", err)),
              Effect.retry(Schedule.spaced(interval)),
            );
            return Stream.fromEffectSchedule(poll, Schedule.spaced(interval)).pipe(
              Stream.filter((chunk) => chunk.length > 0),
            );
          }),
      };

      return service;
    }),
  );
