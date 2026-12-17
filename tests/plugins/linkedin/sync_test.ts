import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect } from "effect";
import { ParticipantId } from "@bernays/server/core";
import { linkedInPlatform } from "@bernays/plugins/linkedin";
import { recordInbox } from "../../../plugins/linkedin/sync.ts";

test("a bad conversation cannot starve later ones or mark a partial cycle complete", async () => {
  const account = { id: ParticipantId("linkedin", "alice"), browserBindings: [] };
  const seen = new Set<string>();
  const memberships = new Map<string, string>();
  const recorded: string[] = [];
  const save = (page: Parameters<typeof recordInbox>[0]) =>
    recordInbox(page, account, memberships, {
      scope: linkedInPlatform.scope,
      append: (event) => Effect.sync(() => {
        recorded.push("senderId" in event ? event.senderId : event.type);
      }),
    }, seen);
  const from = {
    "com.linkedin.voyager.messaging.MessagingMember": {
      miniProfile: { entityUrn: "urn:li:fs_miniProfile:bob" },
    },
  };
  await assert.rejects(save([
    { entityUrn: "bad", events: [{ entityUrn: "broken", from, createdAt: Infinity }] },
    { entityUrn: "good", events: [{ entityUrn: "unknown" }, { entityUrn: "known", from }] },
  ]), /Failed to record 1 conversation/);
  assert.deepEqual(recorded, ["linkedin:bob"]);
  assert.deepEqual([...seen], ["known"]);
  await save([{ entityUrn: "good", events: [{ entityUrn: "unknown", from }] }]);
  assert.deepEqual(recorded, ["linkedin:bob", "linkedin:bob", "ConversationsSynced"]);
});
