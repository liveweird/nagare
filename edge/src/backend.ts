import type { AddCommentResponse, BoardResponse, Card, CommentsResponse, ProjectsResponse } from "./domain.js";
import type { BoardInvalidation } from "./events.js";

const forwardedResponseHeaders = ["cache-control", "content-type", "etag", "location", "www-authenticate", "x-request-id"];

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

  createCard(project: string, input: { title: string; lane?: string; description?: string; tags?: string[] }): Promise<Card> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/cards`, input);
  }

  updateCardDetails(
    project: string,
    cardId: string,
    input: { description: string; tags: string[]; expectedVersion: number },
  ): Promise<Card> {
    return this.#json(
      "POST",
      `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/details`,
      input,
    );
  }

  moveCard(
    project: string,
    cardId: string,
    input: { status: "in_progress"; expectedVersion: number; beforeCardId?: string },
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
    });
    if (upstream.ok && request.method.toUpperCase() === "POST") this.#publishMutation(url.pathname, upstream.status);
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
    const response = await this.#fetch(new URL(path, this.#origin), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      ...(signal === undefined ? {} : { signal }),
    });
    if (response.ok && method === "POST") this.#publishMutation(new URL(path, this.#origin).pathname, response.status);
    const parsed: unknown = await readBody(response);
    if (!response.ok) throw new BackendError(response.status, parsed);
    return parsed as T;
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
      const newComment = segments.length === 7
        && segments[4] === "cards"
        && segments[6] === "comments"
        && status === 201;
      const cardWrite = segments[4] === "cards" && (
        segments.length === 5
        || (segments.length === 7 && (
          segments[6] === "details"
          || segments[6] === "move"
          || segments[6] === "attention"
          || segments[6] === "archive"
          || segments[6] === "restore"
        ))
        || (segments.length === 8 && segments[6] === "attention" && segments[7] === "resolve")
      );
      if (project && (cardWrite || newComment || newMarkdownImport)) this.#publish({ type: "board", project });
    } catch {
      // Notifications are advisory and must not turn a committed write into an apparent failure.
    }
  }
}

interface RelayRequest {
  method: string;
  authorization?: string;
  accept?: string;
  contentType?: string;
  body?: string;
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
