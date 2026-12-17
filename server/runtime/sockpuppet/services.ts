// src/runtime/sockpuppet/services.ts
// Effect-based services for sockpuppets

import { Context, Data, type Effect } from "effect";
import type { JournalEntry } from "$/events/journal.ts";

// Re-export JournalEntry from events for convenience
export type { JournalEntry };

// Journal Entry Input

/**
 * Input for recording a journal entry.
 * The service will add eventId, timestamp, and type automatically.
 */
export interface JournalEntryInput {
  readonly kind: string;
  readonly threadId?: string;
  readonly [key: string]: unknown;
}

// Journal Service

export class JournalError extends Data.TaggedError("JournalError")<{
  readonly operation: "record" | "entries";
  readonly cause: unknown;
}> {}

/**
 * Service for the sockpuppet's chronological log.
 * A participant has its own scope in the shared event store.
 *
 * Used for maintaining state across runs via folding.
 */
export interface JournalService {
  /**
   * Record a journal entry.
   * The service adds eventId, timestamp, correlationId, and type automatically.
   */
  readonly record: (entry: JournalEntryInput) => Effect.Effect<void, JournalError>;

  /**
   * Get all journal entries for this account.
   * Returns entries ordered by timestamp (oldest first).
   *
   * @param since - Optional ISO timestamp to filter entries after
   */
  readonly entries: (since?: string) => Effect.Effect<readonly JournalEntry[], JournalError>;
}

/** Tag for the JournalService */
export class Journal extends Context.Service<
  Journal,
  JournalService
>()("sockpuppet/Journal") {}
