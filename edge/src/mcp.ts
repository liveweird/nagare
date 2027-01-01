import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { BackendClient, BackendError } from "./backend.js";
import { cardStatuses, type Card, type StructuredCardInput } from "./domain.js";
import type { BoardInvalidation } from "./events.js";
import { projectEvents } from "./project-events.js";

const projectSchema = z.object({ slug: z.string(), name: z.string() });
const attentionSchema = z.object({
  question: z.string(),
  blocking: z.boolean(),
  requestedBy: z.enum(["owner", "agent"]),
});
const titleSchema = z.string().min(1).max(200);
const laneSchema = z.string().min(1).max(80);
const externalIdSchema = z.string().refine(value => {
  return value.trim() === value
    && codePointCount(value) >= 1
    && codePointCount(value) <= 200
    && !Array.from(value).some(character => character < " " || character === "\u007f");
}, "External IDs must contain 1 to 200 visible characters on one line without surrounding whitespace");
const cardIdSchema = z.string().min(1).max(200).refine(value => {
  return value.trim() === value
    && !Array.from(value).some(character => character < " " || character === "\u007f");
}, "Card IDs must contain at most 200 visible characters without surrounding whitespace");
const eventCursorSchema = z.string().regex(/^[1-9][0-9]{0,18}$/);
const boardRevisionSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
const browseLimitSchema = z.number().int().min(1).max(50);
const descriptionSchema = z.string().refine(value => codePointCount(value.trim()) <= 4_000, "Must contain at most 4000 characters");
const tagSchema = z.string().refine(value => {
  const trimmed = value.trim();
  return codePointCount(trimmed) >= 1
    && codePointCount(trimmed) <= 40
    && !Array.from(trimmed).some(character => character < " " || character === "\u007f");
}, "Tags must contain 1 to 40 visible characters on one line");
const tagsSchema = z.array(tagSchema).max(10).refine(tags => {
  const trimmed = tags.map(tag => tag.trim());
  return new Set(trimmed).size === trimmed.length;
}, "Tags must be unique after trimming");
const commentBodySchema = z.string().refine(value => {
  const trimmed = value.trim();
  return codePointCount(trimmed) >= 1 && codePointCount(trimmed) <= 4_000;
}, "Must contain 1 to 4000 characters");
const requestIdSchema = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/);
const expectedVersionSchema = z.number().int().positive();
const relatedCardSchema = z.object({
  id: cardIdSchema,
  title: z.string().min(1),
  status: z.enum(cardStatuses),
  archived: z.boolean(),
  blocking: z.boolean().optional(),
});
const checklistTextSchema = z.string().refine(value => {
  const trimmed = value.trim();
  return codePointCount(trimmed) >= 1
    && codePointCount(trimmed) <= 200
    && !Array.from(trimmed).some(character => character < " " || character === "\u007f");
}, "Checklist text must contain 1 to 200 visible characters on one line");
const cardMutationScope = {
  project: z.string().min(1).describe("Project slug"),
  cardId: cardIdSchema,
  expectedVersion: expectedVersionSchema,
};
const markdownSourceSchema = z.string().refine(
  value => Buffer.byteLength(value, "utf8") <= 16_384,
  "Markdown source must be at most 16384 UTF-8 bytes",
);
const structuredSourceSchema = z.string().refine(
  value => Buffer.byteLength(value, "utf8") <= 2_097_152,
  "Structured JSON source must be at most 2 MiB",
);
const markdownCandidateSchema = z.object({
  line: z.number().int().min(1).max(500),
  title: z.string().min(1),
  lane: z.string().min(1),
});
const commentSchema = z.object({
  id: z.string(),
  body: z.string(),
  author: z.enum(["owner", "agent"]),
  createdAt: z.string().datetime(),
});
const estimateMinuteSchema = z.number().int().min(0).max(10_080);
const estimateSchema = z.object({ min: estimateMinuteSchema, max: estimateMinuteSchema })
  .refine(({ min, max }) => min <= max, "Minimum estimate must not exceed the maximum");
const tokenUsageSchema = z.object({
  model: z.string().nullable(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().nullish(),
  cacheWriteInputTokens: z.number().int().nonnegative().nullish(),
  reasoningOutputTokens: z.number().int().nonnegative().nullish(),
});
const agentClientSchema = z.enum(["claude_code", "codex", "other"]);
const agentRunSnapshotFields = {
  client: agentClientSchema,
  state: z.enum(["active", "idle", "finished"]),
  estimateMinutes: estimateSchema.nullable(),
};
const agentRunSchema = z.object({
  ...agentRunSnapshotFields,
  startedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  usage: z.array(tokenUsageSchema),
});
const reportedTokenCount = z.number().int().min(0).max(1_000_000_000_000);
const reportedUsageSchema = z.array(z.object({
  model: z.string().refine(value =>
    value.trim() === value && codePointCount(value) >= 1 && codePointCount(value) <= 200
    && !Array.from(value).some(character => character < " " || character === "\u007f"),
  ).nullable(),
  inputTokens: reportedTokenCount,
  outputTokens: reportedTokenCount,
  cachedInputTokens: reportedTokenCount.nullish(),
  cacheWriteInputTokens: reportedTokenCount.nullish(),
  reasoningOutputTokens: reportedTokenCount.nullish(),
})).max(32).refine(usage => new Set(usage.map(entry => entry.model)).size === usage.length, "Reports require one row per model");
const cardSchema = z.object({
  id: z.string(),
  externalId: externalIdSchema.nullable().optional(),
  title: z.string(),
  lane: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  focused: z.boolean().optional(),
  commentCount: z.number().int().nonnegative(),
  archivedAt: z.string().datetime().nullable(),
  status: z.enum(cardStatuses),
  rank: z.number().int(),
  version: z.number().int().positive(),
  statusSince: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  attention: attentionSchema.nullable(),
  lastAnswer: z.string().min(1).max(4_000).nullable().optional(),
  parent: relatedCardSchema.nullable(),
  children: z.array(relatedCardSchema),
  prerequisites: z.array(relatedCardSchema),
  dependents: z.array(relatedCardSchema),
  checklist: z.array(z.object({ id: eventCursorSchema, text: z.string(), checked: z.boolean(), depth: z.number().int().nonnegative().optional() })),
  agentRun: agentRunSchema.nullable().optional(),
  agentUsage: z.array(tokenUsageSchema).optional(),
  agentUsageByClient: z.array(tokenUsageSchema.extend({ client: agentClientSchema })).optional(),
});
interface StructuredChecklistItem {
  text: string;
  checked?: boolean | undefined;
  depth?: number | undefined;
  children?: StructuredChecklistItem[] | undefined;
}
const structuredChecklistItemSchema: z.ZodType<StructuredChecklistItem> = z.lazy(() => z.object({
  text: checklistTextSchema,
  checked: z.boolean().optional(),
  depth: z.number().int().min(0).max(8).optional(),
  children: z.array(structuredChecklistItemSchema).optional(),
}));
const structuredCardSchema = z.object({
  ref: externalIdSchema,
  title: titleSchema,
  lane: laneSchema.optional(),
  description: descriptionSchema.optional(),
  tags: tagsSchema.optional(),
  focused: z.boolean().optional(),
  status: z.enum(cardStatuses).optional(),
  completed: z.boolean().optional(),
  externalId: externalIdSchema.nullable().optional(),
  archived: z.boolean().optional(),
  parentRef: externalIdSchema.nullable().optional(),
  prerequisites: z.array(z.object({ ref: externalIdSchema, blocking: z.boolean().optional() })).optional(),
  checklist: z.array(structuredChecklistItemSchema).optional(),
});
const laneLayoutSchema = z.object({
  lanes: z.array(laneSchema),
  revision: boardRevisionSchema,
});
const projectOverviewSchema = z.object({
  totalCards: z.number().int().nonnegative(),
  byStatus: z.array(z.object({ status: z.enum(cardStatuses), count: z.number().int().nonnegative() })),
  lanes: z.array(z.object({ name: laneSchema, count: z.number().int().nonnegative() })),
  attentionCount: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  recentCount: z.number().int().nonnegative(),
  activityCursor: eventCursorSchema.nullable(),
});
const cardSearchResultSchema = z.object({
  id: cardIdSchema,
  title: titleSchema,
  lane: laneSchema,
  status: z.enum(cardStatuses),
  rank: z.number().int(),
  version: z.number().int().positive(),
  needsAttention: z.boolean(),
  blocked: z.boolean(),
  commentCount: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
});
const cardSearchPageSchema = z.object({
  cards: z.array(cardSearchResultSchema).max(50),
  nextBefore: eventCursorSchema.nullable(),
});
const projectActivitySchema = z.object({
  events: z.array(z.object({
    id: eventCursorSchema,
    cardId: cardIdSchema.nullable(),
    title: titleSchema.nullable(),
    kind: z.string(),
    actor: z.enum(["owner", "agent"]),
    detail: z.string().max(200),
    createdAt: z.string().datetime(),
    archived: z.boolean(),
  })).max(50),
  nextBefore: eventCursorSchema.nullable(),
  latestEventId: eventCursorSchema.nullable(),
});
const splitCardInputSchema = z.object({
  title: titleSchema,
  lane: laneSchema.optional(),
  description: descriptionSchema.optional(),
  tags: tagsSchema.optional(),
});

export function createNagareMcpHandler(
  apiOrigin: string,
  fetchImpl: typeof fetch = fetch,
  publish: (invalidation: BoardInvalidation) => void = () => {},
) {
  return createMcpHandler(context => buildServer(new BackendClient(
    apiOrigin,
    context.requestInfo?.headers.get("authorization") ?? "",
    fetchImpl,
    publish,
  )));
}

function buildServer(backend: BackendClient): McpServer {
  const server = new McpServer(
    { name: "nagare", version: "0.16.1" },
    { maxToolInputElements: 4_096, extensions: [projectEvents(backend)] },
  );

  server.registerTool(
    "list_projects",
    {
      title: "List Nagare projects",
      description: "List the projects visible to this agent token.",
      outputSchema: z.object({ projects: z.array(projectSchema) }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(() => backend.listProjects()),
  );

  server.registerTool(
    "list_cards",
    {
      title: "List project cards",
      description: "Read a project's board, optionally keeping only one workflow status.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        status: z.enum(cardStatuses).optional(),
      }),
      outputSchema: z.object({ cards: z.array(cardSchema) }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, status }) => toolResult(async () => {
      const board = await backend.getBoard(project);
      return { cards: status === undefined ? board.cards : board.cards.filter(card => card.status === status) };
    }),
  );

  server.registerTool(
    "list_archived_cards",
    {
      title: "List archived cards",
      description: "Read archived project cards in descending archival order.",
      inputSchema: z.object({ project: z.string().min(1).describe("Project slug") }),
      outputSchema: z.object({ cards: z.array(cardSchema), lanes: z.array(laneSchema).optional() }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project }) => toolResult(() => backend.listArchivedCards(project)),
  );

  server.registerTool(
    "export_project",
    {
      title: "Export a project",
      description: "Read the complete project content including lanes, cards, and activity.",
      inputSchema: z.object({ project: z.string().min(1).describe("Project slug") }),
      outputSchema: z.looseObject({ formatVersion: z.literal(1), project: z.unknown(), lanes: z.unknown(), cards: z.unknown(), activity: z.unknown() }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project }) => toolResult(() => backend.exportProject(project)),
  );

  server.registerTool(
    "get_project_overview",
    {
      title: "Get project overview",
      description: "Summarize active cards, statuses, lanes, attention, blockers, recent changes, and the latest activity cursor.",
      inputSchema: z.object({ project: z.string().min(1).describe("Project slug") }),
      outputSchema: projectOverviewSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project }) => toolResult(() => backend.getProjectOverview(project)),
  );

  server.registerTool(
    "search_cards",
    {
      title: "Search project cards",
      description: "Search active cards and refine the results with any combination of status, lane, tag, cursor, and page limit filters.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        q: z.string().min(1).max(200).optional().describe("Literal case-insensitive text search"),
        status: z.enum(cardStatuses).optional(),
        lane: laneSchema.optional(),
        tag: tagSchema.optional(),
        before: eventCursorSchema.optional().describe("Return cards older than this card ID cursor"),
        limit: browseLimitSchema.optional(),
      }),
      outputSchema: cardSearchPageSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, q, status, lane, tag, before, limit }) => toolResult(() => backend.searchCards(project, {
      ...(q === undefined ? {} : { q }),
      ...(status === undefined ? {} : { status }),
      ...(lane === undefined ? {} : { lane }),
      ...(tag === undefined ? {} : { tag: tag.trim() }),
      ...(before === undefined ? {} : { before }),
      ...(limit === undefined ? {} : { limit }),
    })),
  );

  server.registerTool(
    "get_card",
    {
      title: "Get a card",
      description: "Read one card by ID, including its details, attention state, and workflow position.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, cardId }) => toolResult(() => backend.getCard(project, cardId)),
  );

  server.registerTool(
    "get_card_by_external_id",
    {
      title: "Get a card by external ID",
      description: "Find an active or archived card by its exact project-scoped external ID.",
      inputSchema: z.object({ project: z.string().min(1).describe("Project slug"), externalId: externalIdSchema }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, externalId }) => toolResult(() => backend.getCardByExternalId(project, externalId)),
  );

  server.registerTool(
    "list_activity",
    {
      title: "List project activity",
      description: "Read project changes newest first, optionally polling after a cursor or paging before one.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        after: eventCursorSchema.optional().describe("Only events newer than this event cursor"),
        before: eventCursorSchema.optional().describe("Only events older than this event cursor"),
        limit: browseLimitSchema.optional(),
      }),
      outputSchema: projectActivitySchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, after, before, limit }) => toolResult(() => backend.listActivity(project, {
      ...(after === undefined ? {} : { after }),
      ...(before === undefined ? {} : { before }),
      ...(limit === undefined ? {} : { limit }),
    })),
  );

  server.registerTool(
    "list_lanes",
    {
      title: "List project lanes",
      description: "Read active lanes in saved order with the revision required for lane changes.",
      inputSchema: z.object({ project: z.string().min(1).describe("Project slug") }),
      outputSchema: laneLayoutSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project }) => toolResult(() => backend.listLanes(project)),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List card comments",
      description: "Read up to 50 comments on a card, newest first, optionally continuing from a cursor.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        before: eventCursorSchema.optional().describe("Positive decimal comment cursor"),
      }),
      outputSchema: z.object({
        comments: z.array(commentSchema),
        nextBefore: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, cardId, before }) => toolResult(() => backend.listComments(project, cardId, before)),
  );

  server.registerTool(
    "add_comment",
    {
      title: "Add a card comment",
      description: "Append a plain-text comment to a card. Retrying the same request ID is idempotent.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        body: commentBodySchema,
        requestId: requestIdSchema,
      }),
      outputSchema: z.object({ comment: commentSchema, card: cardSchema }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ project, cardId, body, requestId }) => toolResult(() => backend.addComment(
      project,
      cardId,
      { body: body.trim(), requestId },
    )),
  );

  server.registerTool(
    "create_card",
    {
      title: "Register a new idea",
      description: "Create a new card in a project. New agent-created cards enter the New status.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        title: z.string().min(1).max(200),
        lane: z.string().min(1).max(80).optional(),
        description: descriptionSchema.optional(),
        tags: tagsSchema.optional(),
        externalId: externalIdSchema.optional(),
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, title, lane, description, tags, externalId }) => toolResult(() => backend.createCard(project, {
      title,
      ...(lane === undefined ? {} : { lane }),
      ...(description === undefined ? {} : { description }),
      ...(tags === undefined ? {} : { tags: tags.map(tag => tag.trim()) }),
      ...(externalId === undefined ? {} : { externalId }),
    })),
  );

  server.registerTool(
    "update_card_details",
    {
      title: "Update card details",
      description: "Update one or more card detail fields using its current version. Omitted fields are preserved.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        expectedVersion: z.number().int().positive(),
        title: titleSchema.optional(),
        lane: laneSchema.optional(),
        description: descriptionSchema.optional(),
        tags: tagsSchema.optional(),
      }).refine(
        ({ title, lane, description, tags }) => title !== undefined || lane !== undefined || description !== undefined || tags !== undefined,
        "Supply at least one of title, lane, description, or tags",
      ),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, title, lane, description, tags }) => toolResult(() => backend.updateCardDetails(
      project,
      cardId,
      {
        expectedVersion,
        ...(title === undefined ? {} : { title }),
        ...(lane === undefined ? {} : { lane }),
        ...(description === undefined ? {} : { description }),
        ...(tags === undefined ? {} : { tags: tags.map(tag => tag.trim()) }),
      },
    )),
  );

  server.registerTool(
    "update_card_relationships",
    {
      title: "Update card relationships",
      description: "Set or clear a card’s single parent, or add or remove a prerequisite. A prerequisite blocks workflow moves by default; supply blocking on add_prerequisite to set or change that flag.",
      inputSchema: z.object({
        ...cardMutationScope,
        action: z.enum(["set_parent", "clear_parent", "add_prerequisite", "remove_prerequisite"]),
        relatedCardId: cardIdSchema.optional().describe("Required except when clearing the parent"),
        blocking: z.boolean().optional().describe("For add_prerequisite only; omission preserves an existing flag"),
      }).refine(
        ({ action, relatedCardId, blocking }) => (action === "clear_parent" ? relatedCardId === undefined : relatedCardId !== undefined)
          && (blocking === undefined || action === "add_prerequisite"),
        "Supply relatedCardId except when clearing the parent, and blocking only for add_prerequisite",
      ),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, action, relatedCardId, blocking }) => toolResult(
      () => backend.updateCardRelationships(project, cardId, action === "clear_parent"
        ? { expectedVersion, action }
        : { expectedVersion, action, relatedCardId: relatedCardId!, ...(blocking === undefined ? {} : { blocking }) }),
    ),
  );

  server.registerTool(
    "update_card_checklist",
    {
      title: "Update a card checklist",
      description: "Add, rename, check, uncheck, or remove one item. Read the current card version and item IDs with get_card.",
      inputSchema: z.object({
        ...cardMutationScope,
        action: z.enum(["add", "rename", "set_checked", "remove"]),
        itemId: eventCursorSchema.optional(),
        text: checklistTextSchema.optional(),
        checked: z.boolean().optional(),
      }).refine(({ action, itemId, text, checked }) => {
        return (itemId !== undefined) === (action !== "add")
          && (text !== undefined) === (action === "add" || action === "rename")
          && (checked !== undefined) === (action === "set_checked");
      }, "Supply text for add or rename, itemId for every action except add, and checked for set_checked"),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, action, itemId, text, checked }) => toolResult(() => {
      switch (action) {
        case "add":
          return backend.updateCardChecklist(project, cardId, { expectedVersion, action, text: text!.trim() });
        case "rename":
          return backend.updateCardChecklist(project, cardId, { expectedVersion, action, itemId: itemId!, text: text!.trim() });
        case "set_checked":
          return backend.updateCardChecklist(project, cardId, { expectedVersion, action, itemId: itemId!, checked: checked! });
        case "remove":
          return backend.updateCardChecklist(project, cardId, { expectedVersion, action, itemId: itemId! });
      }
    }),
  );

  server.registerTool(
    "preview_markdown_import",
    {
      title: "Preview a Markdown bulk import",
      description: "Read which Markdown checklist items or bullet tasks would enter New. Headings name lanes. Review the candidates and skipped lines before importing.",
      inputSchema: z.object({ project: z.string().min(1).describe("Project slug"), source: markdownSourceSchema }),
      outputSchema: z.object({
        candidates: z.array(markdownCandidateSchema).max(50),
        skipped: z.array(z.object({ line: z.number().int().min(1).max(500), reason: z.string() })).max(500),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ project, source }) => toolResult(() => backend.previewMarkdownImport(project, source)),
  );

  server.registerTool(
    "import_markdown",
    {
      title: "Import a reviewed Markdown backlog",
      description: "Create a batch of cards in New. Supply the original Markdown and the exact candidates from preview_markdown_import. The same request ID and payload can be retried safely.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        source: markdownSourceSchema,
        expectedCandidates: z.array(markdownCandidateSchema).min(1).max(50),
        requestId: requestIdSchema,
      }),
      outputSchema: z.object({ requestId: requestIdSchema, cardIds: z.array(cardIdSchema).min(1).max(50) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ project, ...input }) => toolResult(() => backend.importMarkdown(project, input)),
  );

  server.registerTool(
    "import_structured_cards",
    {
      title: "Import structured cards",
      description: "Create up to 500 project cards with relationships. Agents cannot import focused cards or cards in Release. Supply cards directly, or use source for a JSON array or export_project JSON for large batches. Source is limited to 2 MiB. References identify cards within this request. Retry with the same request ID and payload.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        requestId: requestIdSchema,
        cards: z.array(structuredCardSchema).min(1).max(500).optional(),
        source: structuredSourceSchema.optional(),
      }).refine(({ cards, source }) => (cards === undefined) !== (source === undefined), "Supply exactly one of cards or source"),
      outputSchema: z.object({ requestId: requestIdSchema, cardIds: z.array(cardIdSchema) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ project, requestId, cards, source }) => toolResult(() => backend.importStructuredCards(project, {
      requestId,
      cards: (cards ?? parseStructuredSource(source!)).map(card => ({
        ...card,
        ...(card.tags === undefined ? {} : { tags: card.tags.map(tag => tag.trim()) }),
        ...(card.checklist === undefined ? {} : { checklist: flattenChecklist(card.checklist) }),
      } as StructuredCardInput)),
    })),
  );

  server.registerTool(
    "archive_card",
    {
      title: "Archive a card",
      description: "Archive a project card with resolved attention using its current version. Cards in Feedback can only be archived by the owner.",
      inputSchema: z.object(cardMutationScope),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion }) => toolResult(() => backend.archiveCard(project, cardId, { expectedVersion })),
  );

  server.registerTool(
    "restore_card",
    {
      title: "Restore a card",
      description: "Restore an archived card to its saved workflow position using its current version. Cards archived in Feedback can only be restored by the owner.",
      inputSchema: z.object(cardMutationScope),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion }) => toolResult(() => backend.restoreCard(project, cardId, { expectedVersion })),
  );

  server.registerTool(
    "reorder_card",
    {
      title: "Reorder a card",
      description: "Place a card before another card in its current status, or omit beforeCardId to move it to the end.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        expectedVersion: z.number().int().positive(),
        beforeCardId: cardIdSchema.optional().describe("Place before this card in the same status"),
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, beforeCardId }) => toolResult(() => backend.reorderCard(
      project,
      cardId,
      { expectedVersion, ...(beforeCardId === undefined ? {} : { beforeCardId }) },
    )),
  );

  server.registerTool(
    "merge_cards",
    {
      title: "Merge cards",
      description: "Merge a source card into a destination card and archive the source, optionally replacing destination description or tags. Only the owner can merge a source card in Feedback.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema.describe("Destination card ID"),
        expectedVersion: z.number().int().positive().describe("Destination card version"),
        sourceCardId: cardIdSchema,
        sourceExpectedVersion: z.number().int().positive(),
        description: descriptionSchema.optional(),
        tags: tagsSchema.optional(),
      }),
      outputSchema: z.object({ card: cardSchema, source: cardSchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, sourceCardId, sourceExpectedVersion, description, tags }) => toolResult(
      () => backend.mergeCards(project, cardId, {
        expectedVersion,
        sourceCardId,
        sourceExpectedVersion,
        ...(description === undefined ? {} : { description }),
        ...(tags === undefined ? {} : { tags: tags.map(tag => tag.trim()) }),
      }),
    ),
  );

  server.registerTool(
    "split_card",
    {
      title: "Split a card",
      description: "Create one to nine smaller cards in New while retaining the original card and its history.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        expectedVersion: z.number().int().positive(),
        remainingDescription: descriptionSchema.optional(),
        cards: z.array(splitCardInputSchema).min(1).max(9),
      }),
      outputSchema: z.object({ card: cardSchema, children: z.array(cardSchema) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, remainingDescription, cards }) => toolResult(() => backend.splitCard(
      project,
      cardId,
      {
        expectedVersion,
        ...(remainingDescription === undefined ? {} : { remainingDescription }),
        cards: cards.map(card => ({
          title: card.title,
          ...(card.lane === undefined ? {} : { lane: card.lane }),
          ...(card.description === undefined ? {} : { description: card.description }),
          ...(card.tags === undefined ? {} : { tags: card.tags.map(tag => tag.trim()) }),
        })),
      },
    )),
  );

  server.registerTool(
    "reorder_lanes",
    {
      title: "Reorder project lanes",
      description: "Place a lane before another active lane, or omit beforeLane to move it to the end.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        lane: laneSchema,
        beforeLane: laneSchema.optional(),
        expectedRevision: boardRevisionSchema,
      }),
      outputSchema: laneLayoutSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, lane, beforeLane, expectedRevision }) => toolResult(() => backend.reorderLanes(
      project,
      { lane, expectedRevision, ...(beforeLane === undefined ? {} : { beforeLane }) },
    )),
  );

  server.registerTool(
    "merge_lanes",
    {
      title: "Merge project lanes",
      description: "Move all active cards from a source lane into a target lane, preserving statuses and ranks.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        source: laneSchema,
        target: laneSchema,
        expectedRevision: boardRevisionSchema,
      }),
      outputSchema: laneLayoutSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async ({ project, source, target, expectedRevision }) => toolResult(() => backend.mergeLanes(
      project,
      { source, target, expectedRevision },
    )),
  );

  server.registerTool(
    "split_lane",
    {
      title: "Split a project lane",
      description: "Move selected active cards from a source lane into a new adjacent lane while preserving statuses and ranks.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        source: laneSchema,
        lane: laneSchema.describe("New lane name"),
        cardIds: z.array(cardIdSchema).min(1).max(4_000).refine(ids => new Set(ids).size === ids.length, "Card IDs must be unique"),
        expectedRevision: boardRevisionSchema,
      }),
      outputSchema: laneLayoutSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, source, lane, cardIds, expectedRevision }) => toolResult(() => backend.splitLane(
      project,
      { source, lane, cardIds, expectedRevision },
    )),
  );

  server.registerTool(
    "move_card",
    {
      title: "Change a card’s status",
      description: "Move a card using its current version. Use feedback when implementation and its checks are complete. The owner decides where a Feedback card goes and approves releases by moving the card to Release (releasing). Once approved, follow the project's release procedure and verify the required checks and deployment before moving it from releasing to done. Only the owner can move cards out of New or into Accepted. Blocking attention reserves status changes to the owner.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        status: z.enum(cardStatuses).describe("Destination status"),
        expectedVersion: z.number().int().positive(),
        beforeCardId: cardIdSchema.optional().describe("Place before this card in the destination status"),
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, status, expectedVersion, beforeCardId }) => toolResult(() => backend.moveCard(
      project,
      cardId,
      { status, expectedVersion, ...(beforeCardId === undefined ? {} : { beforeCardId }) },
    )),
  );

  server.registerTool(
    "start_card",
    {
      title: "Start a ready card",
      description: "Move a Ready card to In progress using its current version. A stale version is rejected.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        expectedVersion: z.number().int().positive(),
        beforeCardId: cardIdSchema.optional().describe("Place before this card in In progress"),
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, beforeCardId }) => toolResult(() => backend.moveCard(
      project,
      cardId,
      { status: "in_progress", expectedStatus: "ready", expectedVersion, ...(beforeCardId === undefined ? {} : { beforeCardId }) },
    )),
  );

  server.registerTool(
    "report_card_run",
    {
      title: "Report an agent run",
      description: "Report activity, measured cumulative token usage and an optional remaining-time range for a run explicitly linked to a card. Reuse a run ID and increase sequence for each new snapshot. Retry an unchanged snapshot with its original sequence. Send empty usage when no measurements are available.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        runId: requestIdSchema.describe("A new random UUID for each card-bound run"),
        sequence: z.number().int().min(1).max(2_147_483_647),
        ...agentRunSnapshotFields,
        usage: reportedUsageSchema,
      }),
      outputSchema: z.object({ recorded: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ project, cardId, ...report }) => toolResult(() => backend.reportCardRun(project, cardId, report)),
  );

  server.registerTool(
    "request_attention",
    {
      title: "Request attention",
      description: "Attach a specific owner-facing question to a card without changing its workflow status.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: cardIdSchema,
        expectedVersion: z.number().int().positive(),
        question: z.string().min(1).max(4_000),
        blocking: z.boolean().describe("Whether work cannot continue before the answer"),
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, question, blocking }) => toolResult(() => backend.requestAttention(
      project,
      cardId,
      { question, blocking, expectedVersion },
    )),
  );

  return server;
}

async function toolResult<T extends object>(operation: () => Promise<T>) {
  try {
    const output = await operation();
    return {
      content: [{ type: "text" as const, text: JSON.stringify(output) }],
      structuredContent: output,
    };
  } catch (error) {
    const detail = apiErrorDetail(error);
    return {
      content: [{ type: "text" as const, text: detail }],
      isError: true as const,
    };
  }
}

function apiErrorDetail(error: unknown): string {
  if (error instanceof BackendError) {
    const body = error.body as { detail?: unknown; title?: unknown } | null;
    const detail = typeof body?.detail === "string" ? body.detail : body?.title;
    return typeof detail === "string" ? `Nagare API rejected the request: ${detail}` : error.message;
  }
  return error instanceof Error ? `Nagare API request failed: ${error.message}` : "Nagare API request failed";
}

export function isCard(value: unknown): value is Card {
  return cardSchema.safeParse(value).success;
}

function flattenChecklist(items: StructuredChecklistItem[]): NonNullable<StructuredCardInput["checklist"]> {
  const flattened: NonNullable<StructuredCardInput["checklist"]> = [];
  const visit = (item: StructuredChecklistItem, depth: number): void => {
    const itemDepth = item.depth ?? depth;
    flattened.push({ text: item.text.trim(), ...(item.checked === undefined ? {} : { checked: item.checked }), depth: itemDepth });
    for (const child of item.children ?? []) visit(child, itemDepth + 1);
  };
  for (const item of items) visit(item, 0);
  return flattened;
}

function parseStructuredSource(source: string): z.output<typeof structuredCardSchema>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    throw new Error("Structured source must be valid JSON");
  }
  const cards = parsed !== null && typeof parsed === "object" && "cards" in parsed ? parsed.cards : parsed;
  const result = z.array(structuredCardSchema).min(1).max(500).safeParse(cards);
  if (!result.success) throw new Error("Structured source must contain 1 to 500 valid cards");
  return result.data;
}

function codePointCount(value: string): number {
  return Array.from(value).length;
}
