import type {
  AddCommentResponse,
  AgentRunReport,
  BoardResponse,
  Card,
  CardSearchPage,
  ChecklistChange,
  CommentsResponse,
  LaneLayout,
  MarkdownCandidate,
  MarkdownPreview,
  MarkdownReceipt,
  ProjectActivity,
  ProjectChanges,
  ProjectOverview,
  ProjectExport,
  ProjectsResponse,
  RelationshipChange,
  StructuredCardInput,
} from "./domain.js";
import type { BoardInvalidation } from "./events.js";

const forwardedResponseHeaders = ["cache-control", "content-type", "etag", "location", "www-authenticate", "x-request-id"];
const runReplayHeader = "x-nagare-run-replay";
export const UPSTREAM_TIMEOUT_MS = 15_000;

export interface SessionResponse {
  actor: "owner" | "agent";
  project: string | null;
}

export class BackendError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`Nagare API returned HTTP ${status}`);
  }
}

export class BackendClient {
  readonly #origin: URL;
  readonly #authorization: string;
  readonly #fetch: typeof fetch;
  readonly #publish: (invalidation: BoardInvalidation) => void;

  constructor(
    origin: string,
    authorization: string,
    fetchImpl: typeof fetch = fetch,
    publish: (invalidation: BoardInvalidation) => void = () => {},
    private readonly requestSignal?: AbortSignal,
    private readonly timeoutMs: number = UPSTREAM_TIMEOUT_MS,
  ) {
    this.#authorization = authorization;
    this.#fetch = fetchImpl;
    this.#publish = publish;
    this.#origin = new URL(origin);
    if (!isHttpOrigin(this.#origin)) throw new Error("NAGARE_API_ORIGIN must be an HTTP(S) origin");
    this.#origin.pathname = "/";
    this.#origin.search = "";
    this.#origin.hash = "";
  }

  listProjects(signal?: AbortSignal): Promise<ProjectsResponse> {
    return this.#json("GET", "/api/v1/projects", undefined, signal);
  }

  session(signal?: AbortSignal): Promise<SessionResponse> {
    return this.#json("GET", "/api/v1/session", undefined, signal);
  }

  getBoard(project: string): Promise<BoardResponse> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/board`);
  }

  listArchivedCards(project: string): Promise<BoardResponse> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/archive`);
  }

  exportProject(project: string): Promise<ProjectExport> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/export`);
  }

  getProjectOverview(project: string): Promise<ProjectOverview> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/overview`);
  }

  listActivity(
    project: string,
    filters: { after?: string; before?: string; limit?: number } = {},
  ): Promise<ProjectActivity> {
    return this.#json("GET", withQuery(`/api/v1/projects/${encodeURIComponent(project)}/activity`, filters));
  }

  listChanges(project: string, after: string | undefined, signal: AbortSignal): Promise<ProjectChanges> {
    return this.#json("GET", withQuery(`/api/v1/projects/${encodeURIComponent(project)}/changes`, { after }), undefined, signal);
  }

  listLanes(project: string): Promise<LaneLayout> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/lanes`);
  }

  reorderLanes(
    project: string,
    input: { lane: string; beforeLane?: string; expectedRevision: string },
  ): Promise<LaneLayout> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/lanes/reorder`, input);
  }

  mergeLanes(
    project: string,
    input: { source: string; target: string; expectedRevision: string },
  ): Promise<LaneLayout> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/lanes/merge`, input);
  }

  splitLane(
    project: string,
    input: { source: string; lane: string; cardIds: string[]; expectedRevision: string },
  ): Promise<LaneLayout> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/lanes/split`, input);
  }

  searchCards(
    project: string,
    filters: { q?: string; status?: string; lane?: string; tag?: string; before?: string; limit?: number } = {},
  ): Promise<CardSearchPage> {
    return this.#json("GET", withQuery(`/api/v1/projects/${encodeURIComponent(project)}/cards`, filters));
  }

  getCard(project: string, cardId: string): Promise<Card> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}`);
  }

  reportCardRun(project: string, cardId: string, input: AgentRunReport): Promise<{ recorded: boolean }> {
    const path = `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/runs`;
    return this.#json("POST", path, input);
  }

  getCardByExternalId(project: string, externalId: string): Promise<Card> {
    const path = `/api/v1/projects/${encodeURIComponent(project)}/cards/by-external-id`;
    return this.#json("GET", `${path}?${new URLSearchParams({ externalId })}`);
  }

  listComments(project: string, cardId: string, before?: string): Promise<CommentsResponse> {
    const path = `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/comments`;
    return this.#json("GET", before === undefined ? path : `${path}?${new URLSearchParams({ before })}`);
  }

  addComment(
    project: string,
    cardId: string,
    input: { body: string; requestId: string },
  ): Promise<AddCommentResponse> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/comments`,
      input,
    );
  }

  createCard(project: string, input: { title: string; lane?: string; description?: string; tags?: string[]; externalId?: string }): Promise<Card> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/cards`, input);
  }

  updateCardDetails(
    project: string,
    cardId: string,
    input: { expectedVersion: number; title?: string; lane?: string; description?: string; tags?: string[] },
  ): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/details`,
      input,
    );
  }

  updateCardRelationships(project: string, cardId: string, input: RelationshipChange): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/relationships`,
      input,
    );
  }

  updateCardChecklist(project: string, cardId: string, input: ChecklistChange): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/checklist`,
      input,
    );
  }

  previewMarkdownImport(project: string, source: string): Promise<MarkdownPreview> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/imports/markdown/preview`, { source });
  }

  importMarkdown(
    project: string,
    input: { source: string; expectedCandidates: MarkdownCandidate[]; requestId: string },
  ): Promise<MarkdownReceipt> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/imports/markdown`, input);
  }

  importStructuredCards(project: string, input: { requestId: string; cards: StructuredCardInput[] }): Promise<MarkdownReceipt> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/imports/structured`, input);
  }

  archiveCard(project: string, cardId: string, input: { expectedVersion: number }): Promise<Card> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/archive`, input);
  }

  restoreCard(project: string, cardId: string, input: { expectedVersion: number }): Promise<Card> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/restore`, input);
  }

  reorderCard(
    project: string,
    cardId: string,
    input: { expectedVersion: number; beforeCardId?: string },
  ): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/reorder`,
      input,
    );
  }

  mergeCards(
    project: string,
    cardId: string,
    input: {
      expectedVersion: number;
      sourceCardId: string;
      sourceExpectedVersion: number;
      description?: string;
      tags?: string[];
    },
  ): Promise<{ card: Card; source: Card }> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/merge`,
      input,
    );
  }

  splitCard(
    project: string,
    cardId: string,
    input: {
      expectedVersion: number;
      remainingDescription?: string;
      cards: { title: string; lane?: string; description?: string; tags?: string[] }[];
    },
  ): Promise<{ card: Card; children: Card[] }> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/split`,
      input,
    );
  }

  moveCard(
    project: string,
    cardId: string,
    input: { status: Card["status"]; expectedVersion: number; expectedStatus?: Card["status"]; beforeCardId?: string },
  ): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/move`,
      input,
    );
  }

  requestAttention(
    project: string,
    cardId: string,
    input: { question: string; blocking: boolean; expectedVersion: number },
  ): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/attention`,
      input,
    );
  }

  async relay(pathAndQuery: string, request: RelayRequest): Promise<Response> {
    if (!pathAndQuery.startsWith("/api/v1/")) throw new Error("Only /api/v1 requests can be relayed");
    const url = new URL(pathAndQuery, this.#origin);
    if (url.origin !== this.#origin.origin) throw new Error("Invalid API path");
    const headers = new Headers({ accept: request.accept ?? "application/json" });
    if (request.authorization) headers.set("authorization", request.authorization);
    if (request.contentType) headers.set("content-type", request.contentType);
    const upstream = await this.#fetch(url, {
      method: request.method,
      headers,
      ...(request.body === undefined ? {} : { body: request.body }),
      redirect: "manual",
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (upstream.ok && request.method.toUpperCase() === "POST" && !upstream.headers.has(runReplayHeader)) {
      this.#publishMutation(url.pathname, upstream.status);
    }
    const responseHeaders = new Headers();
    for (const name of forwardedResponseHeaders) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  }

  async #json<T>(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers = new Headers({ accept: "application/json", authorization: this.#authorization });
    if (body !== undefined) headers.set("content-type", "application/json");
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signals = [deadline];
    if (signal) signals.push(signal);
    if (this.requestSignal) signals.push(this.requestSignal);
    try {
      const url = new URL(path, this.#origin);
      const response = await this.#fetch(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "manual",
        signal: AbortSignal.any(signals),
      });
      if (response.ok && method === "POST" && !response.headers.has(runReplayHeader)) {
        this.#publishMutation(url.pathname, response.status);
      }
      const parsed: unknown = await readBody(response);
      if (!response.ok) throw new BackendError(response.status, parsed);
      return parsed as T;
    } catch (error) {
      if (error instanceof BackendError) throw error;
      if (deadline.aborted) {
        throw new BackendError(504, { detail: "The Nagare API did not respond in time" });
      }
      throw new Error("The Nagare API could not be reached", { cause: error });
    }
  }

  #publishMutation(path: string, status: number): void {
    try {
      const segments = path.split("/").filter(Boolean).map(segment => decodeURIComponent(segment));
      if (segments.length === 3 && segments[0] === "api" && segments[1] === "v1" && segments[2] === "projects") {
        this.#publish({ type: "projects" });
        return;
      }
      if (segments.length < 5 || segments[0] !== "api" || segments[1] !== "v1" || segments[2] !== "projects") return;
      const project = segments[3];
      const revokedAgentToken = segments.length === 7
        && segments[4] === "agent-tokens"
        && segments[6] === "revoke";
      if (revokedAgentToken) {
        this.#publish({ type: "projects" });
        return;
      }
      const newMarkdownImport = segments.length === 6
        && segments[4] === "imports"
        && segments[5] === "markdown"
        && status === 201;
      const newStructuredImport = segments.length === 6
        && segments[4] === "imports"
        && segments[5] === "structured"
        && status === 201;
      const newComment = segments.length === 7
        && segments[4] === "cards"
        && segments[6] === "comments"
        && status === 201;
      const cardWrite = segments[4] === "cards" && (
        segments.length === 5
        || (segments.length === 7 && (
          segments[6] === "details"
          || segments[6] === "relationships"
          || segments[6] === "checklist"
          || segments[6] === "move"
          || segments[6] === "reorder"
          || segments[6] === "merge"
          || segments[6] === "split"
          || segments[6] === "attention"
          || segments[6] === "archive"
          || segments[6] === "restore"
          || segments[6] === "runs"
        ))
        || (segments.length === 8 && segments[6] === "attention" && segments[7] === "resolve")
      );
      const laneWrite = segments.length === 6
        && segments[4] === "lanes"
        && (segments[5] === "reorder" || segments[5] === "merge" || segments[5] === "split");
      if (project && (cardWrite || laneWrite || newComment || newMarkdownImport || newStructuredImport)) this.#publish({ type: "board", project });
    } catch {
      // Notifications are advisory and must not turn a committed write into an apparent failure.
    }
  }
}

function withQuery(path: string, values: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value !== undefined) query.set(name, String(value));
  }
  const encoded = query.toString();
  return encoded === "" ? path : `${path}?${encoded}`;
}

interface RelayRequest {
  method: string;
  authorization?: string;
  accept?: string;
  contentType?: string;
  body?: string;
  signal?: AbortSignal;
}

function isHttpOrigin(url: URL): boolean {
  return (url.protocol === "http:" || url.protocol === "https:") && url.username === "" && url.password === "";
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text === "") return null;
  if (response.headers.get("content-type")?.includes("json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return { detail: "The API returned invalid JSON" };
    }
  }
  return { detail: text };
}
