# Bernays Architecture

An Effect-TS runtime for sockpuppets—long-lived programs that simulate humans
interacting with online accounts.

**This document is the authoritative reference for architectural decisions and
implementation patterns.**

---

## Table of Contents

- [Part 1: Conceptual Model](#part-1-conceptual-model)
  - [The Goal](#the-goal)
  - [Design Principles](#design-principles)
  - [The Single Flow](#the-single-flow)
  - [Durable Primitives](#durable-primitives)
- [Part 2: Type System](#part-2-type-system)
  - [Branded Types](#branded-types)
  - [Event Architecture](#event-architecture)
  - [Message Graph Model](#message-graph-model)
  - [View Types](#view-types)
  - [Platform Types](#platform-types)
- [Part 3: Layer Implementation](#part-3-layer-implementation)
  - [Layer 0: Storage](#layer-0-storage)
  - [Layer 1: Browser Pool](#layer-1-browser-pool)
  - [Layer 2: API and Event Bus](#layer-2-api-and-event-bus)
  - [Layer 3: Event Flow](#layer-3-event-flow)
  - [Layer 4: Platform Service](#layer-4-platform-service)
  - [Layer 5: Sockpuppet](#layer-5-sockpuppet)
  - [Agent-to-Agent Briefings](#agent-to-agent-briefings)
- [Part 4: Reference](#part-4-reference)
  - [Module Structure](#module-structure)
  - [Dependency Matrix](#dependency-matrix)
  - [Key Design Decisions](#key-design-decisions)

---

# Part 1: Conceptual Model

## The Goal

Build a runtime for **sockpuppets**—long-lived programs that simulate humans
interacting with online accounts. A sockpuppet wakes up when it wants, checks
its inbox, decides what to do, acts, and records what it did.

The runtime's job is to make this feel natural: the sockpuppet shouldn't care
about browsers, platform APIs, or crash recovery.

**Core requirements:**

1. **Restartable between operations**: You can restart the process between any
   two operations and it will continue safely. Browser sessions persist
   externally. Everything the program "knows" is in an append-only event log.

2. **Human-like interaction**: We model humans who check things on their own
   schedule — not people who react instantly to push notifications. A sockpuppet
   wakes up when it decides to, opens its inbox (already populated by the
   platform layer, just as a web app's frontend populates the page for a human),
   and decides what to do. The sockpuppet doesn't explicitly fetch or sync data
   — it just reads views that are kept current in the background. But it
   controls _when_ it looks and _how often_.

3. **One sockpuppet per account**: The intended model is 1:1 (one sockpuppet
   controls one account), though nothing technically prevents multi-account
   control.

**From the sockpuppet's perspective:**

```typescript
const myBot = Effect.gen(function* () {
  const platform = yield* LinkedInPlatform;
  const journal = yield* Journal;

  const inbox = yield* platform.inbox;
  for (const [threadId, meta] of Object.entries(inbox.byThreadId)) {
    const thread = yield* platform.thread(ThreadId(threadId));
    if (Option.isNone(thread)) continue;

    // Decide, act, remember
    yield* platform.actions.sendMessage()(thread.value.threadId, "Thanks!");
    yield* journal.record({ kind: "replied", threadId });
  }
});
```

**Platform views are eventually consistent.** Actions return without waiting
for the background projection to update the views. For example, after LinkedIn's
`sendMessage` succeeds, an immediate read of `platform.thread` can still omit
the new message.

Sockpuppets must account for that delay when deciding what to do next. Use the
successful action result and record the decision in the journal, as above.
Never resend solely because the message is missing from a subsequent read.
If an action returns `linkedin:record_action`, LinkedIn already completed the
action but writing its receipt failed. Verify the outcome before retrying.
If a decision depends on the updated thread, check again later.

---

## Design Principles

### 1. Sockpuppets See a Simple World

Sockpuppets interact with three services:

- **Platform** — inbox, threads, browsers, contacts, actions
- **Journal** — record decisions, restore state on restart
- **Briefing** — request, accept/decline, and conduct briefings with other
  agents

They never see: EventStore, BrowserPool, Projections, Injection, schemas.
Everything complex is hidden behind these three interfaces.

### 2. One Flow

```
Observation or action → Injector → EventStore → Projection → Platform state → View
```

Each platform has one state per runtime. A plugin folds observations from all
accounts into that state. When a sockpuppet reads a view, the plugin applies
the platform's visibility rules for that viewer.

For example, Alice's session can supply a message that Bob can read because
they belong to the same group chat. Alice's remaining invitation allowance
belongs to Alice alone. Both facts live in the same LinkedIn state.

The plugin decides how to observe the platform. An account can have a private
browser session and a background sync fiber. External tools can also submit
observations through the HTTP API. Sharing state lets one observation inform
many views, even when several sessions fetch overlapping data.

### 3. Derive Everything

Inbox, threads, auth state, rate limits, contacts—all derived from the event
stream by folding events into plugin-wide state. Sockpuppets read from this
state via pure materialization functions.

The EventStore is reactive: it exposes a `subscribe` stream that delivers new
events as they arrive. Projection wraps this stream with Zod validation. How the
stream is produced is an implementation detail inside the EventStore — in-memory
stores push directly on append; Postgres stores poll internally. Nothing above
the Projection knows or cares.

This enables:

- **Restartability**: Rebuild state by replaying events from the store
- **Auditability**: Complete history of everything that happened
- **Eventual consistency**: Views follow the same log but can lag behind writes
- **Swappable backend**: The EventStore boundary hides whether the stream is
  backed by a PubSub, a poll loop, or a native change stream

### 4. Scope-Based Event Routing

Every event has a `scope` field (e.g., `"linkedin"`, `"x"`). This enables:

- Database-level filtering: `WHERE scope = 'linkedin'`
- Schema routing: Look up validation schema by scope
- Type safety: Projections return typed events for their scope

### 5. Platform-Agnostic Core

The runtime knows about `PlatformDefinition`, `PlatformBehavior`, `Projection`.
It doesn't know about LinkedIn or X specifically. Platforms plug in by
registering schemas and behaviors.

### 6. No Cross-Platform Identity

`ParticipantId` is platform-bound. The same human on LinkedIn and X has two
different `ParticipantId` values. Cross-platform identity correlation is out of
scope.

### 7. Globally Unique ParticipantId

ParticipantId uses the format `"{platform}:{id}"` (e.g., `"linkedin:abc123"`).
This makes IDs globally unique and self-describing. Journal entries filter by
participantId alone—no separate platform field needed.

### 8. Accounts Are Bindings, Not Metadata

An account is a **binding** between a platform ID and browser sessions:

```typescript
interface BaseAccount {
  readonly id: ParticipantId;
  readonly browserBindings: readonly BrowserBinding[];
}
```

Accounts do NOT store display names, rate limits, or any platform-controlled
metadata. All dynamic state is derived from events.

### 9. Failures Are Events

No special error handling paths. Platform automation observes what happens and
emits events:

```typescript
{ scope: "linkedin", type: "RestrictionObserved", restrictionType: "weekly_invites_exhausted", retryAfter: "..." }
{ scope: "linkedin", type: "AuthObserved", status: "challenged", challengeType: "captcha" }
```

The behavior's `deriveBrowsers` folds these events to determine browser status.

### 10. Canonical IDs for Restartability

The store deduplicates retries by `eventId`. Two observations of the same
message can have different event IDs. The graph stores a single node for
their common `canonicalId`. LinkedIn derives that ID from the platform,
conversation ID and message URN when observing a message. A LinkedIn
`MessageSent` receipt records the action immediately. The message appears
in the graph once sync observes its URN. This avoids duplicate replies without
merging separate messages that happen to have identical text.

---

## The Single Flow

```mermaid
graph LR
    OBS[Platform Observations] --> INJ[Injection]
    ACT[Platform Actions] --> INJ
    API[HTTP API] --> INJ
    INJ --> ES[(EventStore)]
    ES -->|"subscribe stream"| PR[Projection]
    PR -->|"background fiber folds"| PL[Platform State]
    PL -->|"materialize for viewer"| SP[Sockpuppet]
```

Injection validates the event before appending it. Projection validates stored
events on replay and follows subsequent appends. A read uses the latest state
the projection has applied.

---

## Durable Primitives

The system rests on three durable records:

```mermaid
flowchart LR
    subgraph Durable["Durable State"]
        BC[("Browser Configs")]
        EV[("Events (append-only)")]
        AC[("Accounts (bindings)")]
    end
```

1. **Browser Configs** — How to connect to each persistent browser session.

2. **Events** — Append-only log. The single source of truth. Everything
   else—threads, inbox, auth status, contacts—is derived by folding events.

3. **Accounts** — Bindings between platform IDs and browsers. Contains only `id`
   and `browserBindings`. No metadata.

---

# Part 2: Type System

## Branded Types

Branded types prevent mixing up IDs and stringly-typed values at compile time:

```typescript
type Brand<T, B extends string> = T & { readonly __brand: B };

// Constructor pattern
type ParticipantId = Brand<string, "ParticipantId">;
const ParticipantId = (value: string): ParticipantId => value as ParticipantId;
```

### Core Branded Types

| Type               | Purpose                                                                        |
| ------------------ | ------------------------------------------------------------------------------ |
| `Scope`            | Platform identifier. Extensible string—new platforms without modifying core.   |
| `ParticipantId`    | Any user on a platform (owned accounts AND external contacts). Platform-bound. |
| `ThreadId`         | Conversation identifier. Prevents mixing with message IDs.                     |
| `EventId`          | Deduplication key. Deterministic for messages, random for others.              |
| `CorrelationId`    | Tracing. Links related events across the system.                               |
| `CanonicalId`      | Message identity. Distinct from platform's native message ID.                  |
| `BrowserConfigId`  | Browser session identifier. Don't mix with instance IDs.                       |
| `AgentId`          | Briefing participant identity. Labels agents in shared event log.              |
| `ExecuteErrorCode` | Effect error codes. Branded for extensibility.                                 |

### ParticipantId: Scoped User Identity

`ParticipantId` represents **any user on a platform**—owned accounts or external
contacts. IDs are **platform-prefixed** and carry their scope as a phantom type:

```typescript
// Phantom type parameter enforces scope at compile time
type ParticipantId<TScope extends string = string> = string & {
  readonly __brand: "ParticipantId";
  readonly __scope: TScope;
};

// Constructor enforces the format
const ParticipantId = <TScope extends string>(
  scope: TScope,
  platformId: string,
): ParticipantId<TScope> => `${scope}:${platformId}` as ParticipantId<TScope>;

// Usage
const linkedInUser = ParticipantId("linkedin", "abc123"); // ParticipantId<"linkedin">
const xUser = ParticipantId("x", "456def"); // ParticipantId<"x">

// Type error: can't pass X user to LinkedIn function
// linkedInBehavior.deriveContact(events, xUser);  // ✗ compile error
```

This enables:

- **Compile-time scope safety**: `ParticipantId<"linkedin">` incompatible with
  `ParticipantId<"x">`
- **Global uniqueness**: No collision between platforms
- **Self-describing**: The ID carries its platform context
- **Simple journal queries**: Filter by participantId alone, no extra platform
  field

The distinction between "our account" and "external contact" is contextual
(field naming, enclosing type), not structural.

### Zod Schema Factory for ParticipantId

Runtime validation ensures the prefix matches the expected scope:

```typescript
const participantIdSchema = <TScope extends string>(scope: TScope) =>
  z.string()
    .refine(
      (s): s is `${TScope}:${string}` => s.startsWith(`${scope}:`),
      { message: `ParticipantId must be prefixed with "${scope}:"` },
    )
    .transform((s): ParticipantId<TScope> => s as ParticipantId<TScope>);

// Usage in platform schemas
const LINKEDIN_SCOPE = "linkedin" as const;

const LinkedInAuthObservedSchema = CorrelatedEventSchema.extend({
  scope: z.literal(LINKEDIN_SCOPE),
  participantId: participantIdSchema(LINKEDIN_SCOPE), // validates "linkedin:..."
  // ...
});
```

The schema factory ties the Zod validation to the same scope literal used in the
event schema, ensuring consistency.

### ExecuteErrorCode: Extensible Errors

Effect errors use a branded `ExecuteErrorCode` rather than a fixed union:

```typescript
type ExecuteErrorCode = Brand<string, "ExecuteErrorCode">;
const ExecuteErrorCode = (value: string): ExecuteErrorCode =>
  value as ExecuteErrorCode;
```

Platforms can define their own error codes without modifying core types.

---

## Event Architecture

### Scoped Events

Every event carries a `scope` field identifying which platform owns it:

```typescript
const StorableEventSchema = z.object({
  scope: z.string().transform(Scope),
  type: z.string(),
  eventId: z.string().transform(EventId),
  timestamp: z.string(),
});

type StorableEvent = z.infer<typeof StorableEventSchema>;
```

**Why a separate scope field?**

- Database filtering: `WHERE scope = 'linkedin'` pushes filtering to the DB
- Schema routing: Look up validation schema by `event.scope`
- Clear separation: `scope` = where it belongs, `type` = what it is

### Event Schema Hierarchy

Events form an inheritance chain using Zod's `.extend()`:

```typescript
// Base: minimum shape for storage
const StorableEventSchema = z.object({
  scope: z.string().transform(Scope),
  type: z.string(),
  eventId: z.string().transform(EventId),
  timestamp: z.string(),
});

// Extended: adds correlation for tracing
const CorrelatedEventSchema = StorableEventSchema.extend({
  correlationId: z.string().transform(CorrelationId),
  causationId: z.string().transform(CorrelationId).optional(),
});
```

All domain events extend `CorrelatedEventSchema`.

### Event templates and platform unions

Plugins extend shared templates with their own fields. Each event type in the
[LinkedIn union](plugins/linkedin/schemas.ts) declares whether it needs an
account by including the fields from `accountFields("linkedin")`.

```typescript
const account = accountFields("linkedin");
const LinkedInEventSchema = z.discriminatedUnion("type", [
  LinkedInAuthObservedSchema.extend(account),
  LinkedInAnchorMessageObservedSchema,
  LinkedInConversationParticipantsObservedSchema,
  // ...
]);
```

---

## Message Graph Model

### Why a Graph?

Platforms don't agree on what a "thread" is:

- **LinkedIn**: Conversations with explicit participant lists
- **X**: DM threads via conversation_id
- **Email**: Threads fork on subject change
- **Slack**: Threads branch from any message

Messages form a graph via `predecessorId` references. The plugin decides how
to group those messages and which ones a viewer can read.

### Message Types

```typescript
interface BaseMessage {
  readonly canonicalId: CanonicalId;
  readonly senderId: ParticipantId;
  readonly content?: string;
}

// Thread root with platform-specific anchor
interface AnchorMessage<TAnchor> extends BaseMessage {
  readonly kind: "anchor";
  readonly anchor: TAnchor;
}

// References predecessor, forming a graph
interface ReplyMessage extends BaseMessage {
  readonly kind: "reply";
  readonly predecessorId: CanonicalId;
}

type Message<TAnchor> = AnchorMessage<TAnchor> | ReplyMessage;
```

### Example Graph

```mermaid
flowchart TB
    M1["AnchorMessage<br/>canonicalId: abc123<br/>anchor: {conversationId}"]
    M2["ReplyMessage<br/>canonicalId: def456<br/>predecessorId: abc123"]
    M3["ReplyMessage<br/>canonicalId: ghi789<br/>predecessorId: def456"]

    M1 --> M2 --> M3
```

### Thread Graph Building

The [graph](server/views/graph.ts) indexes messages by canonical ID and
records edges from predecessors to replies. `threadNodes` walks from one or
more roots, visits each node once and sorts the selected messages by time.
A plugin can filter individual messages during traversal.

LinkedIn groups roots by native conversation ID. Two accounts may have fetched
different slices of a chat, each starting with a different message. Both slices
belong to the same conversation. The inbox, thread lookup and `sendMessage`
use that conversation ID. Message IDs identify nodes within the graph.

### Who can read a conversation?

Suppose Alice, Bob and Carol belong to a LinkedIn group chat. Only Alice's
session observes a message. The [LinkedIn materializer](plugins/linkedin/behavior.ts)
shows the message to all three members. Dave cannot find the chat in his
inbox, open it by ID or learn about its participants through a contact lookup.
Each member's unread count depends on their own activity.

The initial anchor supplies a participant list. A newer explicit
`ConversationParticipantsObserved` snapshot can change membership even when
there are no new messages. Old anchors cannot undo that change. Following
[LinkedIn's group chat history rules](https://www.linkedin.com/help/linkedin/answer/a566306),
a new member sees earlier messages. Once the latest snapshot excludes a
viewer, the plugin hides the whole conversation from that viewer.

Membership is only as current as the last observed roster. A `since` filter
narrows the messages after the membership check, preserving the context needed
to decide visibility. Another platform could instead check membership at the
time of each message if its events record that history.

---

## View Types

Views are what sockpuppets see—derived from events, extensible per platform.

### Inbox View

An index of threads with metadata for sorting/filtering:

```typescript
interface BaseInboxView<TThreadSummary = Record<string, never>> {
  readonly byThreadId: Readonly<Record<string, TThreadSummary>>;
}

// Platform extends
interface LinkedInInbox extends BaseInboxView<LinkedInThreadSummary> {
  readonly syncedAt: string;
  readonly pendingInvitations: number;
}
```

### Thread View

```typescript
interface BaseThreadView<TAnchor> {
  readonly threadId: ThreadId;
  readonly messages: readonly MessageView[];
  readonly participants: readonly Participant[];
  readonly anchor: TAnchor;
}

interface MessageView {
  readonly id: CanonicalId;
  readonly senderId: ParticipantId;
  readonly content?: string;
  readonly timestamp: string;
}

interface Participant {
  readonly id: ParticipantId;
  readonly name?: string;
}
```

### Contact View

Information about participants derived from observed events. Scoped to platform:

```typescript
interface BaseContact<TScope extends string = string> {
  readonly id: ParticipantId<TScope>;
  readonly name?: string;
}

// Platform extends with scope
interface LinkedInContact extends BaseContact<"linkedin"> {
  readonly headline?: string;
  readonly profileUrl?: string;
}
```

### Account View

Binding between platform ID and browser sessions. Scoped to platform:

```typescript
interface BaseAccount<TScope extends string = string> {
  readonly id: ParticipantId<TScope>;
  readonly browserBindings: readonly BrowserBinding[];
}

// Platform extends with scope
interface LinkedInAccount extends BaseAccount<"linkedin"> {}
```

### Browser View

Platform-specific browser status derived from auth/rate-limit events:

```typescript
interface BaseBoundBrowser {
  readonly configId: BrowserConfigId;
  readonly isRunning: boolean;
  readonly metadata: Record<string, unknown>;
}

// Platform extends — discriminated union on authStatus
type LinkedInBrowser =
  | BaseBoundBrowser & {
    readonly authStatus: "authenticated";
    readonly profileViewingMode: string;
  }
  | BaseBoundBrowser & {
    readonly authStatus: "challenged";
    readonly challengeType: string;
  }
  | BaseBoundBrowser & { readonly authStatus: "expired" }
  | BaseBoundBrowser & { readonly authStatus: "unknown" };
```

---

## Platform Types

### PlatformMethod: Curried Effects

All platform effects follow a curried pattern for consistent browser selection:

```typescript
interface ExecuteOptions {
  readonly preferConfigId?: BrowserConfigId;
}

type PlatformMethod<
  TArgs extends readonly unknown[],
  TResult,
  TError,
> = (
  options?: ExecuteOptions,
) => (...args: TArgs) => Effect.Effect<TResult, TError>;
```

**Usage:**

```typescript
// Default browser selection
yield * platform.actions.sendMessage()(threadId, content);

// Explicit browser preference
yield *
  platform.actions.sendMessage({ preferConfigId: mobileId })(threadId, content);
```

The curried pattern ensures type-level enforcement: every effect must accept
`ExecuteOptions` first.

### PlatformBehavior and PlatformDefinition

A plugin declares its event, state, account and view types together as
[`PlatformTypes`](server/platforms/mod.ts). Its definition pairs the platform
scope and identity namespace with schemas and a behavior.

- `emptyState()` creates the platform state without choosing a viewer.
- `applyEvent(state, event)` updates shared facts and any account-specific
  facts carried by the event.
- `materializeInbox(state, viewerId, since?)` and
  `materializeThread(state, viewerId, threadId, since?)` apply the plugin's
  visibility rules.
- `materializeContact(state, viewerId, participantId)` distinguishes the
  person looking from the person being looked up.
- `materializeBrowsers(state, account, running)` uses the account's bindings
  and the set of running browser configurations.

### PlatformService

The account service binds the viewer once. A sockpuppet calls
`platform.thread(id)` and `platform.contact(id)` without supplying a viewer.
The plugin's actions capture the same account and its browser and write
dependencies when the service is built.

---

# Part 3: Layer Implementation

## System Overview

```mermaid
graph TB
    subgraph "Layer 0: Storage"
        DB[(Database)]
        ES[(EventStore)]
        CS[(ConfigStore)]
    end

    subgraph "Layer 1: Browser Pool"
        BP[BrowserPool]
    end

    subgraph "Layer 2: API"
        API[Hono API]
    end

    subgraph "Layer 3: Event Flow"
        INJ[Injection]
        PR[Projection]
    end

    subgraph "Layer 4: Platform"
        PS[Platform State]
        PL[Platform Service]
        JN[Journal]
        BR[Briefing]
    end

    subgraph "Layer 5: Sockpuppet"
        SP[Sockpuppet]
    end

    ES --> DB
    CS --> DB
    BP --> CS
    API --> INJ
    PL -->|"actions emit events"| INJ
    INJ --> ES
    ES -->|"subscribe stream"| PR
    PR -->|"fold once per runtime"| PS
    PL -->|"bind viewer"| PS
    API -->|"bind viewer"| PS
    PL --> BP
    JN --> INJ
    JN --> PR
    BR --> INJ
    BR --> PR
    SP --> PL
    SP --> JN
    SP --> BR
```

---

## Layer 0: Storage

Raw persistence. Schema-agnostic.

### Database

```typescript
interface DatabaseService {
  readonly query: <T>(
    sql: string,
    params?: unknown[],
  ) => Effect.Effect<T[], DatabaseError>;
  readonly execute: (
    sql: string,
    params?: unknown[],
  ) => Effect.Effect<void, DatabaseError>;
}

class Database extends Context.Tag("Database")<Database, DatabaseService>() {}
```

### EventStore

The [store](server/store/types.ts) appends events in order. After fetching
a scope, a reader calls `subscribe(scope, lastEventId)` to receive everything
appended after its last event, including writes during startup. A subscription
without a cursor starts at the beginning. A message's creation time can
predate the last append, so timestamps are only used for time filters.

- The [in-memory store](server/store/memory.ts) tracks the current log length
  in a `SubscriptionRef`. Each subscriber reads forward from its own position.
- [PostgreSQL](server/store/postgres.ts) assigns positions under a transaction
  advisory lock. Local commits wake subscribers. Polling picks up writes from
  other processes.

### ConfigStore

Browser configurations:

```typescript
interface BrowserConfig {
  readonly id: BrowserConfigId;
  readonly context: string;
  readonly proxy?: ProxyConfig;
}

interface ConfigStoreService {
  readonly get: (
    id: BrowserConfigId,
  ) => Effect.Effect<Option<BrowserConfig>, ConfigStoreError>;
  readonly list: () => Effect.Effect<
    readonly BrowserConfig[],
    ConfigStoreError
  >;
  readonly upsert: (
    config: BrowserConfig,
  ) => Effect.Effect<void, ConfigStoreError>;
  readonly remove: (
    id: BrowserConfigId,
  ) => Effect.Effect<boolean, ConfigStoreError>;
}

class ConfigStore
  extends Context.Tag("ConfigStore")<ConfigStore, ConfigStoreService>() {}
```

---

## Layer 1: Browser Pool

Browser lifecycle management. Launches browsers and returns CDP WebSocket URLs.
Platforms connect to CDP themselves using whatever framework they prefer
(Playwright, Puppeteer, raw CDP, etc.).

### BrowserPool

```typescript
interface CdpSession {
  readonly configId: BrowserConfigId;
  readonly cdpUrl: string;
}

interface BrowserPoolService {
  readonly launch: (
    configId: BrowserConfigId,
  ) => Effect.Effect<CdpSession, BrowserError>;
  readonly stop: (
    configId: BrowserConfigId,
  ) => Effect.Effect<void, BrowserError>;
  readonly isRunning: (configId: BrowserConfigId) => Effect.Effect<boolean>;
  readonly getSession: (
    configId: BrowserConfigId,
  ) => Effect.Effect<CdpSession, BrowserError>;
}

class BrowserPool
  extends Context.Tag("BrowserPool")<BrowserPool, BrowserPoolService>() {}
```

Implementations (Browserbase, local Playwright) provide `BrowserPoolService`
directly.

---

## Layer 2: API and Event Bus

The [HTTP API](api/src/context.ts) binds each plugin to its live state and
account store. For a view request it resolves the account and uses the same
materializers as the worker. An unknown account or invisible thread returns
`404`. A failed read returns an error.

**Trust boundary.** These rules model what each account sees. The API has no
caller authentication. A caller can select another account, submit events or
read the deployment-wide raw log. Keep the API inside the deployment's trust
boundary.

---

## Layer 3: Event Flow

Type-safe event ingestion, persistence, broadcast, and hydration.

```mermaid
flowchart LR
    WRITE[Writers] -->|"validate → append"| INJ[Injection]
    INJ --> ES[(EventStore)]
    ES -->|"validate → read"| PR[Projection]
    PR --> READ[Readers]
```

### Injection and projection

[`makeInjector`](server/projections/injector.ts) validates submissions from
actions, background observation and HTTP against the plugin's schema. Events
that describe an account's own actions or session use `accountFields`. The
worker supplies the bound account ID. HTTP checks that the submitted account
exists. Shared observations such as group chat messages and participant
lists can stand on their own.

[`makeProjection`](server/projections/projection.ts) reads one scope. It
validates both replay and subscription batches, logging and skipping records
that fail the schema. The platform layer owns both helpers.

---

## Layer 4: Platform Service

### One state per platform per runtime

[`definePlatform`](server/platforms/service.ts) creates a `State` service and
a `stateLayer` for the plugin. The runtime provides this layer once. Startup
replays stored events into an empty state and starts one subscription after
the last event. A separate API process maintains its own copy from the same
log. Neither process waits for a fresh browser observation before serving views.

If the live reducer throws, it may have partially updated state. The layer
logs the failure, stops serving views for that platform and retries a full
replay with backoff. Worker reads wait for a successful rebuild and can be
interrupted on shutdown. HTTP reads return 503 if still waiting after two
seconds. A persistent failure keeps workers waiting until the cause is fixed.

### Binding an account

[`makePlatformLayer`](server/runtime/sockpuppet/platform-runtime.ts) gets the
shared state and binds `state.views(account)` and `state.injectorFor(account)`.
It passes the account, browser pool and writer to the plugin's action factory
and optional sync fiber. Only the account's platform service reaches the
sockpuppet.

The [reference worker](agents/src/browser-layer.ts) starts each browser on
first use and releases its sessions on exit. Each additional browser can
incur a Browserbase charge. The first binding is the initial default.
Calling `yield* platform.preferBrowser(mobileId)` changes the default for
future actions and the next sync cycle on that service instance. In-flight
work keeps its session. Call `yield* platform.preferBrowser()` to reset.
An action's `preferConfigId` overrides the default for that call alone.
Only browsers bound to the account can be selected.

A LinkedIn sync fiber observes that account's inbox and session. It can report membership changes independently
of new messages. A plugin fed entirely through HTTP can omit sync.

### Journal

Sockpuppet memory. Uses per-participant scopes for efficient queries:

```typescript
// Scope is per-participant, e.g., "journal:linkedin:abc123"
const makeJournalScope = (participantId: string): Scope =>
  Scope(`journal:${participantId}`);

interface JournalEntry extends StorableEvent {
  readonly scope: Scope; // e.g., "journal:linkedin:abc123"
  readonly type: "Entry";
  readonly participantId: ParticipantId;
  readonly kind: string;
  readonly [key: string]: unknown;
}

interface JournalService {
  readonly record: (entry: { kind: string; [k: string]: unknown }) => Effect.Effect<void, JournalError>;
  readonly entries: (since?: string) => Effect.Effect<readonly JournalEntry[], JournalError>;
}

class Journal extends Context.Tag("Journal")<Journal, JournalService>() {}

// Creates its own Injection/Projection layers internally with per-participant scope
const makeJournalLayer = (
  participantId: ParticipantId,
): Layer.Layer<Journal, never, EventStoreTag>;
```

The Journal never sees the raw EventStore directly. `makeJournalLayer` creates
Injection and Projection layers internally with the participant-specific scope.
This pushes filtering to the EventStore level:

- **Database**: `WHERE scope = 'journal:linkedin:abc123'` (index seek)
- **Subscribe stream**: Only receives events for this participant
- **No in-memory filter**: All events returned belong to this participant

**Why per-participant scopes:** With a single `"journal"` scope, every bot would
fetch all journal events from all bots, then filter in memory. With 100 bots
each having 1000 entries, each bot would fetch 100,000 events to get its 1000.
Per-participant scopes push the filter to the database where indexes make it
O(1) instead of O(N).

---

## Layer 5: Sockpuppet

The sockpuppet sees only Platform, Journal, and Briefing. The platform updates
views in the background. The sockpuppet uses those views and its journal to
decide what to do.

```typescript
const linkedInBot = Effect.gen(function* () {
  const platform = yield* LinkedInPlatform;
  const journal = yield* Journal;
  const briefing = yield* Briefing;

  // ─────────────────────────────────────────────────────────────────────────
  // Restore state from journal
  // ─────────────────────────────────────────────────────────────────────────
  const pastEntries = yield* journal.entries();
  const repliedThreads = new Set(
    pastEntries.filter((e) => e.kind === "replied").map((e) =>
      e.threadId as string
    ),
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Handle incoming briefings
  // ─────────────────────────────────────────────────────────────────────────
  const pending = yield* briefing.pending;
  for (const req of pending) {
    yield* briefing.accept(req.briefingId);
    yield* briefing.send(
      req.briefingId,
      `Online with ${repliedThreads.size} threads handled.`,
    );
    yield* briefing.end(req.briefingId, {
      summary: { threadsHandled: repliedThreads.size },
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Check available browsers
  // ─────────────────────────────────────────────────────────────────────────
  const browsers = yield* platform.browsers;
  const usable = browsers.filter((b) =>
    b.isRunning && b.authStatus === "authenticated"
  );

  if (usable.length === 0) {
    yield* journal.record({ kind: "waiting", reason: "no_browsers" });
    yield* Effect.sleep(Duration.minutes(5));
    return;
  }

  // Pick browser based on time of day
  const mobile = usable.find((b) => b.metadata.deviceType === "mobile");
  const desktop = usable.find((b) => b.metadata.deviceType === "desktop");
  const hour = new Date().getHours();
  const preferred = hour >= 7 && hour < 18
    ? (mobile ?? desktop)
    : (desktop ?? mobile);

  // ─────────────────────────────────────────────────────────────────────────
  // Process inbox — already populated by the background sync fiber
  // ─────────────────────────────────────────────────────────────────────────
  const inbox = yield* platform.inbox;

  for (const [threadId, _meta] of Object.entries(inbox.byThreadId)) {
    if (repliedThreads.has(threadId)) continue;

    const thread = yield* platform.thread(ThreadId(threadId));
    if (Option.isNone(thread)) continue;

    const lastMsg = thread.value.messages.at(-1);
    if (!lastMsg || lastMsg.senderId === platform.participantId) continue;

    // Look up sender
    const sender = yield* platform.contact(lastMsg.senderId);
    if (Option.isSome(sender)) {
      yield* Effect.log(`Message from: ${sender.value.name ?? "unknown"}`);
    }

    // Send reply with browser preference
    yield* platform.actions.sendMessage({
      preferConfigId: preferred?.configId,
    })(
      ThreadId(threadId),
      "Thanks for reaching out!",
    );

    yield* journal.record({ kind: "replied", threadId });
    repliedThreads.add(threadId);

    yield* Effect.sleep(Duration.seconds(randomBetween(30, 90)));
  }
});
```

---

## Agent-to-Agent Briefings

Any participant in the bernays system — sockpuppets, the `brief` user gateway,
future tooling — can conduct structured conversations with any other
participant. A **briefing** is a lifecycle-managed dialogue between two named
agents, tracked through events in the `"briefing"` scope of a single shared
event store.

### Centralized Event Log Model

All participants share one Postgres event store. There is no HTTP transport
between agents for briefings — the shared store is the rendezvous point. Each
participant is identified by an `AgentId` (a branded string) provided at
construction time.

```mermaid
graph TB
    A[Agent A] -->|write/read| ES[(Shared EventStore)]
    B[Agent B] -->|write/read| ES
    U[Brief User Gateway] -->|write/read| ES
```

Agent A writes a `BriefingRequested` event with `fromAgent: "agent-a"`,
`toAgent: "agent-b"`. Agent B sees it next time it polls its pending briefings.
No resolution, no URL mapping, no network hop between agents.

### Agent Identity

Agent identity uses the `AgentId` branded type:

```typescript
type AgentId = Brand<string, "AgentId">;
const AgentId = (value: string): AgentId => value as AgentId;
```

Every event field that identifies an agent (`fromAgent`, `toAgent`, `sender`,
`acceptedBy`, `declinedBy`, `endedBy`) carries an `AgentId`. No `"self"`
convention — events store real names. The `BriefingService` is constructed with
a `self: AgentId` that identifies the local participant, used for filtering
(which briefings are mine) and stamping outgoing events.

The `brief` user gateway is just another participant with its own `AgentId`
(e.g., `AgentId("user")`). It reads and writes the same event log as every
sockpuppet.

### Briefing Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Requested: Agent A writes BriefingRequested
    Requested --> Active: Agent B writes BriefingAccepted
    Requested --> Declined: Agent B writes BriefingDeclined
    Active --> Active: Either agent writes BriefingMessageSent
    Active --> Ended: Either agent writes BriefingEnded
    Declined --> [*]
    Ended --> [*]
```

1. **Requested** — Agent A generates a `BriefingId` and writes a
   `BriefingRequested` event to the shared store.

2. **Accepted/Declined** — Agent B polls its pending briefings, sees the
   request, and writes `BriefingAccepted` or `BriefingDeclined`.

3. **Messages** — Either agent writes `BriefingMessageSent` events. Both sides
   see messages by reading the shared event stream.

4. **Ended** — Either agent writes `BriefingEnded`. An optional summary captures
   the outcome.

### Event Schema

All briefing events use the `"briefing"` scope and extend `CorrelationMetadata`.
Every agent identity field is an `AgentId`:

```typescript
// Lifecycle events (all inherit timestamp from StorableEvent)
BriefingRequested   { briefingId, fromAgent, toAgent, topic, scheduledAt?, context? }
BriefingAccepted    { briefingId, acceptedBy }
BriefingDeclined    { briefingId, declinedBy, reason? }
BriefingMessageSent { briefingId, sender, content }
BriefingEnded       { briefingId, endedBy, reason?, summary? }
```

- Every event carries a `timestamp` (ISO 8601) from `StorableEvent` — this is
  when the event was recorded.
- `BriefingRequested.scheduledAt` is when the briefing should occur. Omit for
  immediate.
- Messages are timestamped via the event's `timestamp` field.
- The derived `BriefingView` exposes `requestedAt`, `scheduledAt`, `acceptedAt`,
  and `endedAt` — all derived from the corresponding event timestamps.

### Briefing Service

The `Briefing` service is what sockpuppets `yield*` to participate in briefings
— both initiating and receiving. It wraps event injection/projection and agent
identity into a single interface. The service is constructed with the agent's
identity; Injection and Projection for the briefing scope are created
internally.

```typescript
const makeBriefingLayer = (
  self: AgentId,
): Layer.Layer<
  Briefing | Injector<BriefingEvent> | Projection<BriefingEvent>,
  never,
  EventStoreTag
>;
```

The sockpuppet refers to other agents by name. No URL resolution, no HTTP
client, no retries — the shared store handles everything.

```typescript
interface BriefingService {
  // ── Views (derived from shared events, filtered to this agent) ─────────
  /** Briefings where this agent is the recipient and hasn't responded yet. */
  readonly pending: Effect.Effect<readonly BriefingView[]>;
  /** All briefings currently in progress involving this agent. */
  readonly active: Effect.Effect<readonly BriefingView[]>;
  /** All briefings this agent is involved in. */
  readonly all: Effect.Effect<readonly BriefingView[]>;
  /** Look up a single briefing. */
  readonly get: (id: string) => Effect.Effect<Option<BriefingView>>;

  // ── Actions (single write to shared store) ─────────────────────────────
  /** Request a new briefing with another agent. */
  readonly request: (
    agent: string,
    topic: string,
    options?: { scheduledAt?: string; context?: Record<string, unknown> },
  ) => Effect.Effect<BriefingView, BriefingError>;

  /** Accept a pending briefing request. */
  readonly accept: (
    briefingId: string,
  ) => Effect.Effect<BriefingView, BriefingError>;

  /** Decline a pending briefing request. */
  readonly decline: (
    briefingId: string,
    reason?: string,
  ) => Effect.Effect<BriefingView, BriefingError>;

  /** Send a message in an active briefing. */
  readonly send: (
    briefingId: string,
    content: string,
  ) => Effect.Effect<void, BriefingError>;

  /** End a briefing, optionally with a reason and structured summary. */
  readonly end: (
    briefingId: string,
    options?: { reason?: string; summary?: Record<string, unknown> },
  ) => Effect.Effect<BriefingView, BriefingError>;
}

class Briefing extends Context.Tag("Briefing")<Briefing, BriefingService>() {}
```

**Initiating a briefing:**

```typescript
const briefBot = Effect.gen(function* () {
  const briefing = yield* Briefing;
  const journal = yield* Journal;

  const b = yield* briefing.request("agent-b", "Daily Status Sync");

  yield* briefing.send(
    b.briefingId,
    "Processed 42 messages today. 3 require follow-up.",
  );

  yield* briefing.end(b.briefingId, {
    summary: { messagesProcessed: 42, followUps: 3 },
  });

  yield* journal.record({
    kind: "briefing_completed",
    briefingId: b.briefingId,
  });
});
```

**Responding to incoming briefings:**

```typescript
const responderBot = Effect.gen(function* () {
  const briefing = yield* Briefing;
  const journal = yield* Journal;

  // Check what's waiting for us
  const pending = yield* briefing.pending;

  for (const req of pending) {
    if (req.topic.includes("Status Sync")) {
      yield* briefing.accept(req.briefingId);
    } else {
      yield* briefing.decline(req.briefingId, "Not relevant right now");
      continue;
    }

    // Read messages and respond
    const current = yield* briefing.get(req.briefingId);
    if (Option.isNone(current)) continue;

    const lastMsg = current.value.messages.at(-1);
    if (lastMsg) {
      yield* briefing.send(req.briefingId, `Acknowledged: ${lastMsg.content}`);
    }

    yield* briefing.end(req.briefingId, {
      summary: { status: "synced" },
    });
  }
});
```

### API Routes

The API exposes read-only access to briefing state for dashboards and tooling.
Agents write directly to the shared store via `BriefingService` — no POST
endpoints are needed.

| Method | Path                          | Description                                    |
| ------ | ----------------------------- | ---------------------------------------------- |
| GET    | `/briefings?agentId=...`      | List briefings for an agent (optional &status) |
| GET    | `/briefings/{id}?agentId=...` | Get a specific briefing                        |

### The `brief` Package

The `brief` package is a user-facing HTTP gateway into the briefing system. It
allows external callers (dashboards, LLM orchestrators) to open conversations
with agents and exchange messages.

`brief` is just another `BriefingService` participant with its own `AgentId`
(e.g., `AgentId("user")`). It has no database of its own — it reads and writes
the same shared Postgres event log. Its routes are thin wrappers:

- `POST /conversations` calls `briefing.request(agentId, topic)`
- `POST /conversations/:id/messages` calls `briefing.send(id, content)`
- `GET /conversations/:id/messages` reads `briefing.get(id).messages`
- `DELETE /conversations/:id` calls `briefing.end(id)`

### Views

Briefing state is derived from events by pure functions, following the same
pattern as platform views. `BriefingView` is a discriminated union on `status` —
each state carries exactly the fields that exist in that state.

Events store real `AgentId` values — no normalization. `fromAgent` is who
initiated, `toAgent` is who was asked. The view derivation function takes a
`self: AgentId` parameter for **filtering** (which briefings involve me), not
for transforming field values.

```typescript
interface BriefingBase {
  readonly briefingId: string;
  readonly fromAgent: AgentId;
  readonly toAgent: AgentId;
  readonly topic: string;
  readonly requestedAt: string;
  readonly scheduledAt?: string;
  readonly context?: Record<string, unknown>;
  readonly messages: readonly {
    readonly sender: AgentId;
    readonly content: string;
    readonly timestamp: string;
  }[];
}

type BriefingView =
  | (BriefingBase & { status: "requested" })
  | (BriefingBase & { status: "declined"; reason?: string })
  | (BriefingBase & { status: "active"; acceptedAt: string })
  | (BriefingBase & {
    status: "ended";
    acceptedAt: string;
    endedBy: AgentId;
    endedAt: string;
    reason?: string;
    summary?: Record<string, unknown>;
  });
```

---

# Part 4: Reference

## Module Structure

```
plugins/                         # Platform plugins
├── linkedin/
│   ├── mod.ts                   # Platform definition export
│   ├── schemas.ts               # Event schemas
│   ├── state.ts                 # Shared graph and account-specific state
│   ├── behavior.ts              # applyEvent and materialize* functions
│   ├── service.ts               # Platform actions (sendMessage, etc.)
│   ├── sync.ts                  # Observe conversations and account status
│   ├── contact.ts               # LinkedInContact type
│   └── account.ts               # LinkedInAccount, store
├── x/
│   └── ...                      # Same structure
└── reddit/
    └── ...                      # Same structure

server/
├── core/                        # Branded types, utilities
├── events/                      # StorableEvent, CorrelatedEvent, templates, briefing
├── views/                       # Base view types (inbox, thread, contact, browser)
├── store/                       # EventStore, ConfigStore
├── browsers/                    # BrowserPool, CDP session management
├── briefing/                    # Agent-to-agent briefing service and views
├── projections/                 # Projection, Injection
├── platforms/                   # PlatformDefinition, PlatformService, PlatformBehavior
└── runtime/                     # Journal, platform layer factories

api/src/
├── context.ts                   # Stores and bound platform services
├── schemas.ts                   # Shared Zod schemas for OpenAPI
├── bus.ts                       # Event validation + injection
├── server.ts                    # Hono app, middleware, OpenAPI spec
├── main.ts                      # Entry point (Bun.serve)
└── routes/
    ├── events.ts                # POST /events, GET /events
    ├── views.ts                 # Derived views (inbox, threads, browsers, contacts)
    ├── configs.ts               # Browser config CRUD
    └── briefings.ts             # Read-only briefing views for dashboards

brief/
├── context.ts                   # Server context (shared event store + BriefingService)
├── schemas.ts                   # Wire-format Zod schemas for OpenAPI
├── server.ts                    # Hono app, middleware, OpenAPI spec
├── main.ts                      # Entry point (Bun.serve)
└── routes/
    ├── conversations.ts         # Create, list, get, end conversations
    └── messages.ts              # Send and list messages
```

---

## Dependency Matrix

| Layer | Service        | Depends On                  | Responsibility                                                                           |
| ----- | -------------- | --------------------------- | ---------------------------------------------------------------------------------------- |
| 0     | `Database`     | —                           | Raw SQL access                                                                           |
| 0     | `EventStore`   | Database                    | Append-only event log (Effect service)                                                   |
| 0     | `ConfigStore`  | Database                    | Browser configs                                                                          |
| 1     | `BrowserPool`  | ConfigStore                 | Launch browsers, return CDP URLs                                                         |
| 2     | `API`          | Platform state, stores      | HTTP event bus, account views and control plane                                          |
| 3     | `Injection`    | EventStore                  | Validated writes                                                                         |
| 3     | `Projection`   | EventStore                  | Validated reads                                                                          |
| 4     | Platform state | EventStore                  | One replay and subscription per platform per runtime                                     |
| 4     | `Platform`     | Platform state, BrowserPool | Account views, actions and optional background observation                               |
| 4     | `Journal`      | EventStore                  | Sockpuppet decision log (creates injection/projection internally, per-participant scope) |
| 4     | `Briefing`     | EventStore                  | Agent-to-agent structured conversations (creates injection/projection internally)        |
| 5     | `Sockpuppet`   | Platform, Journal, Briefing | Human-like agent                                                                         |

---

## Key Design Decisions

### Why `Scope` is a Branded String

Extensibility. New platforms can be added without modifying core types. A union
would require core changes for each platform.

### Why Projections and Injections Exist

Type safety at boundaries. Platform services get typed events from Projection—
guaranteed. Writers go through Injection—validated. No path to read wrong events
or write malformed ones.

Projections also handle scope filtering at the database level (via
`WHERE scope = 'linkedin'`). This means behaviors receive pre-filtered events
and never need to check `event.scope` manually. The filtering responsibility
lives in one place (projection layer), not scattered across behavior functions.

### Why Browser Bindings Are on Accounts

An account can be logged into multiple browsers (mobile, desktop). The
sockpuppet decides which to use based on its own logic. Browser bindings connect
accounts to their available browsers.

### Why Behaviors Are Incremental Folds + Pure Materialization

Behaviors define two things: how events fold into state (`applyEvent`) and how
state materializes into views (`materialize*`). The fold mutates in place for
efficiency; the materialization is a pure read. Both are testable, predictable,
and easy to reason about. State is plugin-wide (shared across accounts), and
account-specific views are pure projections from that state.

### Why ParticipantId Is Platform-Prefixed

The format `"{platform}:{id}"` makes IDs globally unique and self-describing.
Journal entries filter by participantId alone—no extra platform field. IDs from
different platforms never collide (`"linkedin:123"` vs `"x:123"`).

### Why Events Have Both `eventId` and `correlationId`

- `eventId`: Deduplication key, deterministic for messages
- `correlationId`: Tracing, links related events

Different purposes, must not be confused.

### Why Actions Are Curried

The pattern `(options?) => (...args) => Effect` ensures type-level enforcement
that all actions accept `ExecuteOptions`. No forgetting the parameter.

### Why Actions Live in `actions` Property

The plugin supplies the action types. Keeping them under `platform.actions`
makes operations with external effects easy to distinguish from view reads.

### Why Event Scope and Identity Are Separate

The event scope selects a log. The identity namespace determines which
participant IDs the platform accepts. LinkedIn and Dojo use separate event
scopes (`linkedin` and `linkedindojo`) while both use `linkedin` participant
IDs. Each plugin defines its own schemas, state, reducer and views. Plugins
can use the server's graph primitives without importing each other's code.
