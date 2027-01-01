import { EventsError, EventsExtension } from "@modelcontextprotocol/server/ext/events";
import * as z from "zod/v4";
import { BackendClient, BackendError } from "./backend.js";
import { cardIdSchema } from "./card-id.js";
import { cardStatuses, type ProjectChange } from "./domain.js";

const project = z.string().max(48).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const actor = z.enum(["owner", "agent"]);
const inputSchema = z.strictObject({
  project: project.describe("Project slug authorized by this agent token"),
  cardId: cardIdSchema.optional().describe("Watch only this card"),
  actor: actor.optional().describe("Limit delivery to changes by the owner or by agents"),
});
const payloadSchema = z.strictObject({
  project, cardId: cardIdSchema.nullable(), actor, kind: z.string(),
  fromStatus: z.enum(cardStatuses).nullable(), status: z.enum(cardStatuses).nullable(),
});

interface Topic {
  name: string;
  description: string;
  matches: (event: ProjectChange) => boolean;
}

const topics: Topic[] = [
  { name: "board.changed", description: "Any recorded card or lane activity, including reorders and imports.", matches: () => true },
  { name: "card.ready", description: "An active Ready card becomes actionable. Use get_card to check its current version before claiming it.",
    matches: e => e.kind === "ready" || (e.kind === "unblocked" && e.status === "ready") },
  { name: "card.status_changed", description: "A card moves between workflow statuses. Excludes reorders.",
    matches: e => e.kind === "moved" && e.fromStatus !== e.status },
  { name: "card.unblocked", description: "An active card loses its last blocking prerequisite or blocking question.",
    matches: e => e.kind === "unblocked" },
  { name: "attention.resolved", description: "The owner answers a question. Read the answer with get_card.",
    matches: e => e.kind === "attention_resolved" },
  { name: "comment.added", description: "A new comment is posted. Read the discussion with list_comments.",
    matches: e => e.kind === "comment_added" },
];

// createMcpHandler constructs a server for each request. Its own authenticated
// backend reads the durable project log even on idle checks, enforcing revocation.
export function projectEvents(backend: BackendClient) {
  const events = new EventsExtension({ checkIntervalMs: 1_000, defaultNextPollMs: 5_000, pollSubscriptionTtlMs: 15_000 });
  for (const { name, description, matches } of topics) {
    events.registerEvent(name, {
      description, inputSchema, payloadSchema, delivery: { webhook: false },
      async check(ctx, args, cursor) {
        const prefix = `v1:${args.project}:${name}:${args.cardId ?? "*"}:${args.actor ?? "*"}:`;
        const after = cursor?.slice(prefix.length);
        if (cursor !== null && (!cursor.startsWith(prefix) || !/^(0|[1-9][0-9]{0,18})$/.test(after!))) {
          throw new EventsError("invalidParams", "Use a cursor from the same project, event and filters.");
        }
        const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(5_000)]);
        const page = await backend.listChanges(args.project, after, signal).catch(error => {
          if (error instanceof BackendError) {
            if (error.status === 401 || error.status === 403) throw new EventsError("forbidden", "Project access denied.");
            if (error.status === 404) throw new EventsError("notFound", "Project unavailable.");
            if (error.status === 400) throw new EventsError("invalidParams", "Invalid change cursor.");
          }
          throw new Error("Unable to read project changes.");
        });
        const occurrences = [];
        for (const change of page.events) {
          if (!matches(change) || (args.cardId && change.cardId !== args.cardId) || (args.actor && change.actor !== args.actor)) continue;
          if (occurrences.length >= (ctx.maxEvents ?? 50)) {
            // Resume before the first matching row we couldn't deliver.
            return { events: occurrences, cursor: prefix + occurrences.at(-1)!.eventId, hasMore: true };
          }
          const { id, createdAt, ...facts } = change;
          occurrences.push({ eventId: id, timestamp: createdAt, data: { project: args.project, ...facts } });
        }
        return { events: occurrences, cursor: prefix + page.cursor, hasMore: page.hasMore };
      },
    });
  }
  return events;
}
