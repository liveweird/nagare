import type { BoardResponse, Card, ProjectsResponse } from "./domain.js";

const forwardedResponseHeaders = ["content-type", "etag", "location", "www-authenticate", "x-request-id"];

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

  constructor(
    origin: string,
    authorization: string,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.#authorization = authorization;
    this.#fetch = fetchImpl;
    this.#origin = new URL(origin);
    if (!isHttpOrigin(this.#origin)) throw new Error("NAGARE_API_ORIGIN must be an HTTP(S) origin");
    this.#origin.pathname = "/";
    this.#origin.search = "";
    this.#origin.hash = "";
  }

  listProjects(): Promise<ProjectsResponse> {
    return this.#json("GET", "/api/v1/projects");
  }

  getBoard(project: string): Promise<BoardResponse> {
    return this.#json("GET", `/api/v1/projects/${encodeURIComponent(project)}/board`);
  }

  createCard(project: string, input: { title: string; lane?: string }): Promise<Card> {
    return this.#json("POST", `/api/v1/projects/${encodeURIComponent(project)}/cards`, input);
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
    const responseHeaders = new Headers();
    for (const name of forwardedResponseHeaders) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  }

  async #json<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers = new Headers({ accept: "application/json", authorization: this.#authorization });
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await this.#fetch(new URL(path, this.#origin), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
    });
    const parsed: unknown = await readBody(response);
    if (!response.ok) throw new BackendError(response.status, parsed);
    return parsed as T;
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
