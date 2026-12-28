import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { BackendClient, BackendError } from "./backend.js";
import { cardStatuses, type Card } from "./domain.js";
import type { BoardInvalidation } from "./events.js";

const projectSchema = z.object({ slug: z.string(), name: z.string() });
const attentionSchema = z.object({
  question: z.string(),
  blocking: z.boolean(),
  requestedBy: z.enum(["owner", "agent"]),
});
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
const commentSchema = z.object({
  id: z.string(),
  body: z.string(),
  author: z.enum(["owner", "agent"]),
  createdAt: z.string().datetime(),
});
const cardSchema = z.object({
  id: z.string(),
  title: z.string(),
  lane: z.string(),
  description: z.string(),
  tags: z.array(z.string()),
  commentCount: z.number().int().nonnegative(),
  archivedAt: z.string().datetime().nullable(),
  status: z.enum(cardStatuses),
  rank: z.number().int(),
  version: z.number().int().positive(),
  statusSince: z.string().datetime().optional(),
  updatedAt: z.string().datetime().optional(),
  attention: attentionSchema.nullable(),
  lastAnswer: z.string().min(1).max(4_000).nullable().optional(),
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
    { name: "nagare", version: "0.1.0" },
    { maxToolInputElements: 32 },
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
      return status === undefined ? board : { cards: board.cards.filter(card => card.status === status) };
    }),
  );

  server.registerTool(
    "list_comments",
    {
      title: "List card comments",
      description: "Read up to 50 comments on a card, newest first, optionally continuing from a cursor.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: z.string().min(1),
        before: z.string().regex(/^[1-9][0-9]*$/).optional().describe("Positive decimal comment cursor"),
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
        cardId: z.string().min(1),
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
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, title, lane, description, tags }) => toolResult(() => backend.createCard(project, {
      title,
      ...(lane === undefined ? {} : { lane }),
      ...(description === undefined ? {} : { description }),
      ...(tags === undefined ? {} : { tags: tags.map(tag => tag.trim()) }),
    })),
  );

  server.registerTool(
    "update_card_details",
    {
      title: "Update card details",
      description: "Replace the description and tags on a card using its current version.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: z.string().min(1),
        expectedVersion: z.number().int().positive(),
        description: descriptionSchema,
        tags: tagsSchema,
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, description, tags }) => toolResult(() => backend.updateCardDetails(
      project,
      cardId,
      { description, tags: tags.map(tag => tag.trim()), expectedVersion },
    )),
  );

  server.registerTool(
    "start_card",
    {
      title: "Start a ready card",
      description: "Move a Ready card to In progress using its current version. A stale version is rejected.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: z.string().min(1),
        expectedVersion: z.number().int().positive(),
        beforeCardId: z.string().min(1).optional().describe("Place before this card in In progress"),
      }),
      outputSchema: cardSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ project, cardId, expectedVersion, beforeCardId }) => toolResult(() => backend.moveCard(
      project,
      cardId,
      { status: "in_progress", expectedVersion, ...(beforeCardId === undefined ? {} : { beforeCardId }) },
    )),
  );

  server.registerTool(
    "request_attention",
    {
      title: "Request attention",
      description: "Attach a specific owner-facing question to a card without changing its workflow status.",
      inputSchema: z.object({
        project: z.string().min(1).describe("Project slug"),
        cardId: z.string().min(1),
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

function codePointCount(value: string): number {
  return Array.from(value).length;
}
