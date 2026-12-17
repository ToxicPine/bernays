// api/src/bus.ts
// Event bus — validate, enrich, and inject events into the store

import { Effect } from "effect";
import { type Scope, Scope as makeScope } from "@bernays/server/core";
import type { StorableEvent } from "@bernays/server/store";
import type { ServerContext } from "./context.ts";

// =============================================================================
// Types
// =============================================================================

export type BusErrorCode =
  | "UnknownScope"
  | "ValidationFailed"
  | "InjectionFailed";

export interface BusError {
  readonly code: BusErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

export const busError = (
  code: BusErrorCode,
  message: string,
  cause?: unknown,
): BusError => ({ code, message, cause });

// =============================================================================
// Submit
// =============================================================================

/**
 * Submit a raw event payload to the bus.
 *
 * 1. Resolves scope from the payload
 * 2. Validates against the platform's event schema
 * 3. Checks ownership and appends the validated event
 */
export const submitEvent = (
  ctx: ServerContext,
  payload: unknown,
): Effect.Effect<StorableEvent, BusError> =>
  Effect.gen(function* () {
    // Payload must be an object with a scope field
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("scope" in payload)
    ) {
      return yield* Effect.fail(
        busError(
          "ValidationFailed",
          "Payload Must Be An Object With A 'scope' Field",
        ),
      );
    }

    const rawScope = payload.scope;
    if (typeof rawScope !== "string" || rawScope.length === 0) {
      return yield* Effect.fail(
        busError("ValidationFailed", "Scope Must Be A Non-Empty String"),
      );
    }

    const scope: Scope = makeScope(rawScope);

    const platform = ctx.platforms.get(scope);
    if (!platform) {
      return yield* Effect.fail(
        busError("UnknownScope", `No Platform Registered For Scope '${rawScope}'`),
      );
    }

    const parseResult = platform.eventSchema.safeParse(payload);
    if (!parseResult.success) {
      return yield* Effect.fail(
        busError(
          "ValidationFailed",
          `Event Validation Failed: ${parseResult.error.message}`,
        ),
      );
    }

    const event = parseResult.data;

    if (
      !("accountId" in event) || typeof event.accountId !== "string" ||
      !(yield* platform.hasAccount(event.accountId))
    ) {
      return yield* Effect.fail(
        busError("ValidationFailed", "A registered accountId is required"),
      );
    }

    yield* ctx.eventStore.append([event]).pipe(
      Effect.mapError((err) => busError("InjectionFailed", err.message, err.cause)),
    );
    return event;
  });
