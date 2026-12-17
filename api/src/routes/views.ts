// api/src/routes/views.ts
// View routes — read derived views (inbox, threads, browsers, contacts, accounts)
//
// View payloads are platform-specific and polymorphic. The response schemas
// describe base fields accurately and use .passthrough() for platform extensions.
// Domain→wire conversion uses schema.parse() at the boundary — no casts needed.

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { Effect, Option } from "effect";
import { Scope as makeScope, ThreadId } from "@bernays/server/core";
import type { ServerContext } from "../context.ts";
import {
  AccountListResponseSchema,
  AccountResponseSchema,
  BrowsersResponseSchema,
  ContactResponseSchema,
  ErrorSchema,
  InboxResponseSchema,
  ThreadResponseSchema,
} from "../schemas.ts";

// =============================================================================
// Serialization — domain → wire via Zod .parse()
//
// Domain types have readonly arrays and branded string IDs.
// Wire-format Zod schemas describe the plain JSON shapes (mutable arrays,
// plain strings). We use schema.parse() at the API boundary to:
//   1. Validate the shape matches what OpenAPI promises
//   2. Strip readonly / brands — the parsed output is the schema's output type
//   3. Pass through platform-specific fields via .passthrough()
//
// No casts, no JSON.parse(JSON.stringify()), no `as any`.
// =============================================================================

// =============================================================================
// Param Schemas
// =============================================================================

const PlatformParam = z.object({
  platform: z.string().min(1).openapi({
    param: { name: "platform", in: "path" },
    example: "linkedin",
  }),
});

const PlatformAccountParam = z.object({
  platform: z.string().min(1).openapi({
    param: { name: "platform", in: "path" },
    example: "linkedin",
  }),
  id: z.string().min(1).openapi({
    param: { name: "id", in: "path" },
    example: "abc123",
  }),
});

const ThreadParam = PlatformAccountParam.extend({
  threadId: z.string().min(1).openapi({
    param: { name: "threadId", in: "path" },
    example: "thread-001",
  }),
});

const ContactParam = PlatformAccountParam.extend({
  participantId: z.string().min(1).openapi({
    param: { name: "participantId", in: "path" },
    example: "contact-456",
  }),
});

const SinceQuery = z.object({
  since: z.string().optional().openapi({ example: "2026-01-01T00:00:00Z" }),
});

// =============================================================================
// Route Definitions
// =============================================================================

const listAccountsRoute = createRoute({
  method: "get",
  path: "/{platform}/accounts",
  tags: ["Views"],
  description: "List all accounts for a platform.",
  request: { params: PlatformParam },
  responses: {
    200: {
      content: {
        "application/json": { schema: AccountListResponseSchema },
      },
      description: "List of accounts",
    },
    404: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Unknown platform",
    },
  },
});

const getAccountRoute = createRoute({
  method: "get",
  path: "/{platform}/accounts/{id}",
  tags: ["Views"],
  description: "Get a single account by platform-scoped participant ID.",
  request: { params: PlatformAccountParam },
  responses: {
    200: {
      content: {
        "application/json": { schema: AccountResponseSchema },
      },
      description: "Account found",
    },
    404: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Account or platform not found",
    },
  },
});

const unavailable = {
  content: { "application/json": { schema: ErrorSchema } },
  description: "Platform views are rebuilding",
};

// Keep HTTP requests bounded even if a persistent reducer failure prevents replay.
const readView = <A>(view: Effect.Effect<A>) =>
  Effect.runPromise(Effect.timeoutOption(view, "2 seconds"));

const getInboxRoute = createRoute({
  method: "get",
  path: "/{platform}/accounts/{id}/inbox",
  tags: ["Views"],
  description: "Derive the inbox view for an account by folding events.",
  request: { params: PlatformAccountParam, query: SinceQuery },
  responses: {
    503: unavailable,
    200: {
      content: {
        "application/json": { schema: InboxResponseSchema },
      },
      description: "Derived inbox",
    },
    404: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Platform or projection not found",
    },
  },
});

const getThreadRoute = createRoute({
  method: "get",
  path: "/{platform}/accounts/{id}/threads/{threadId}",
  tags: ["Views"],
  description: "Derive a thread view by folding events for a specific thread.",
  request: { params: ThreadParam, query: SinceQuery },
  responses: {
    503: unavailable,
    200: {
      content: {
        "application/json": { schema: ThreadResponseSchema },
      },
      description: "Derived thread",
    },
    404: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Thread not found",
    },
  },
});

const getBrowsersRoute = createRoute({
  method: "get",
  path: "/{platform}/accounts/{id}/browsers",
  tags: ["Views"],
  description:
    "Derive browser status for an account by folding auth/rate-limit events.",
  request: { params: PlatformAccountParam },
  responses: {
    503: unavailable,
    200: {
      content: {
        "application/json": { schema: BrowsersResponseSchema },
      },
      description: "Derived browser status",
    },
    404: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Account not found",
    },
  },
});

const getContactRoute = createRoute({
  method: "get",
  path: "/{platform}/accounts/{id}/contacts/{participantId}",
  tags: ["Views"],
  description: "Derive contact info for a participant from observed events.",
  request: { params: ContactParam },
  responses: {
    503: unavailable,
    200: {
      content: {
        "application/json": { schema: ContactResponseSchema },
      },
      description: "Derived contact",
    },
    404: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Contact not found",
    },
  },
});

// =============================================================================
// App
// =============================================================================

export const viewsRoutes = (ctx: Pick<ServerContext, "platforms">) => {
  const app = new OpenAPIHono();

  const loadView = (platform: string, id: string, since?: string) => {
    const api = ctx.platforms.get(makeScope(platform));
    return api && Effect.runPromise(api.views(id, since));
  };

  // GET /:platform/accounts
  app.openapi(listAccountsRoute, async (c) => {
    const { platform } = c.req.valid("param");
    const resolved = ctx.platforms.get(makeScope(platform));
    if (!resolved) {
      return c.json({ error: "Unknown Platform" }, 404);
    }
    const accounts = await Effect.runPromise(resolved.list());
    return c.json(
      AccountListResponseSchema.parse({ accounts }),
      200,
    );
  });

  // GET /:platform/accounts/:id
  app.openapi(getAccountRoute, async (c) => {
    const { platform, id } = c.req.valid("param");
    const resolved = ctx.platforms.get(makeScope(platform));
    if (!resolved) {
      return c.json({ error: "Unknown Platform" }, 404);
    }
    const result = await Effect.runPromise(resolved.get(id));
    if (Option.isNone(result)) {
      return c.json({ error: "Account Not Found" }, 404);
    }
    return c.json(
      AccountResponseSchema.parse({ account: result.value }),
      200,
    );
  });

  // GET /:platform/accounts/:id/inbox
  app.openapi(getInboxRoute, async (c) => {
    const { platform, id } = c.req.valid("param");
    const { since } = c.req.valid("query");
    const view = await loadView(platform, id, since);
    if (!view) return c.json({ error: "Account Not Found" }, 404);
    const result = await readView(view.inbox);
    if (Option.isNone(result)) return c.json({ error: "Platform views are rebuilding" }, 503);
    const inbox = result.value;
    return c.json(
      InboxResponseSchema.parse({ inbox }),
      200,
    );
  });

  // GET /:platform/accounts/:id/threads/:threadId
  app.openapi(getThreadRoute, async (c) => {
    const { platform, id, threadId: rawThreadId } = c.req.valid("param");
    const { since } = c.req.valid("query");
    const view = await loadView(platform, id, since);
    if (!view) return c.json({ error: "Account Not Found" }, 404);
    const result = await readView(view.thread(ThreadId(rawThreadId)));
    if (Option.isNone(result)) return c.json({ error: "Platform views are rebuilding" }, 503);
    const thread = result.value;
    if (!thread) {
      return c.json({ error: "Thread Not Found" }, 404);
    }
    return c.json(
      ThreadResponseSchema.parse({ thread }),
      200,
    );
  });

  // GET /:platform/accounts/:id/browsers
  app.openapi(getBrowsersRoute, async (c) => {
    const { platform, id } = c.req.valid("param");
    const view = await loadView(platform, id);
    if (!view) return c.json({ error: "Account Not Found" }, 404);
    const result = await readView(view.browsers());
    if (Option.isNone(result)) return c.json({ error: "Platform views are rebuilding" }, 503);
    const browsers = result.value;
    return c.json(
      BrowsersResponseSchema.parse({ browsers }),
      200,
    );
  });

  // GET /:platform/accounts/:id/contacts/:participantId
  app.openapi(getContactRoute, async (c) => {
    const { platform, id, participantId: rawParticipantId } = c.req.valid("param");
    const view = await loadView(platform, id);
    if (!view) return c.json({ error: "Account Not Found" }, 404);
    const result = await readView(view.contact(rawParticipantId));
    if (Option.isNone(result)) return c.json({ error: "Platform views are rebuilding" }, 503);
    const contact = result.value;
    if (!contact) {
      return c.json({ error: "Contact Not Found" }, 404);
    }
    return c.json(
      ContactResponseSchema.parse({ contact }),
      200,
    );
  });

  return app;
};
