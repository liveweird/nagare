import type { ActivityPage, AgentToken, Board, Card, CardComment, CardId, CardStatusVisit, CardsPage, CommentsPage, ImportCandidate, ImportPreview, LanesState, Project, ProjectOverview, Status, StructuredImportCard } from "./types";

interface ProblemDetails {
  detail?: string;
  title?: string;
  type?: string;
}

export type BoardEvent =
  | { type: "ready" }
  | { type: "projects" }
  | { type: "board"; project: string };

const MAX_EVENT_BUFFER = 64 * 1024;
const BROWSER_SESSION_PATH = "/api/v1/browser-session";
const BROWSER_PROOF_HEADER = "X-Nagare-Browser";
const BROWSER_SESSION_READY = 204;

export interface BrowserSessionWire {
  path: typeof BROWSER_SESSION_PATH;
  proofHeaders: Record<typeof BROWSER_PROOF_HEADER, string>;
  ticketBody: { ticket: string };
  successStatus: typeof BROWSER_SESSION_READY;
}

type BrowserProof = BrowserSessionWire["proofHeaders"][typeof BROWSER_PROOF_HEADER];
type BrowserTicketBody = BrowserSessionWire["ticketBody"];

export type BoardAccess = string | { browserProof: BrowserProof };

function authorizedFetch(access: BoardAccess, path: string, init?: RequestInit): Promise<Response> {
  const bearer = typeof access === "string";
  return fetch(path, {
    ...init,
    credentials: bearer ? "omit" : "same-origin",
    ...(!bearer ? { cache: "no-store", redirect: "error" } as const : {}),
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
      ...(bearer ? { Authorization: `Bearer ${access}` } : { [BROWSER_PROOF_HEADER]: access.browserProof }),
    },
  });
}

export async function connectBrowserSession(browserProof: BrowserProof, ticket?: BrowserTicketBody["ticket"]): Promise<boolean> {
  const response = await authorizedFetch({ browserProof }, BROWSER_SESSION_PATH, {
    ...(ticket === undefined ? { method: "GET" } : { method: "POST", body: JSON.stringify({ ticket } satisfies BrowserTicketBody) }),
    signal: AbortSignal.timeout(10_000),
  });
  return response.status === BROWSER_SESSION_READY;
}

export async function disconnectBrowserSession(browserProof: BrowserProof): Promise<void> {
  const response = await authorizedFetch({ browserProof }, BROWSER_SESSION_PATH, {
    method: "DELETE", signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== BROWSER_SESSION_READY) throw await apiError(response);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly type?: string) {
    super(message);
  }
}

export class NagareApi {
  constructor(private readonly access: BoardAccess) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await authorizedFetch(this.access, path, init);
    if (!response.ok) throw await apiError(response);
    return response.json() as Promise<T>;
  }

  async listProjects(): Promise<Project[]> {
    return (await this.request<{ projects: Project[] }>("/api/v1/projects")).projects;
  }

  async listenForEvents(signal: AbortSignal, receive: (event: BoardEvent) => void | Promise<void>): Promise<void> {
    const response = await authorizedFetch(this.access, "/api/v1/events", {
      headers: { Accept: "text/event-stream" },
      signal,
    });
    if (!response.ok) throw await apiError(response);
    if (!response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
      throw new Error("The live update endpoint returned an unexpected content type");
    }
    if (!response.body) throw new Error("The live update stream returned no body");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        let boundary = eventBoundary(buffer);
        while (boundary) {
          const frame = buffer.slice(0, boundary.index);
          if (frame.length > MAX_EVENT_BUFFER) throw new Error("The live update stream sent an oversized event");
          buffer = buffer.slice(boundary.index + boundary.length);
          const event = parseEvent(frame);
          if (event) await receive(event);
          boundary = eventBoundary(buffer);
        }
        if (buffer.length > MAX_EVENT_BUFFER) throw new Error("The live update stream sent an oversized event");
        if (done) return;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // The fetch may already have aborted the reader.
      }
      reader.releaseLock();
    }
  }

  createProject(input: Project): Promise<Project> {
    return this.request("/api/v1/projects", { method: "POST", body: JSON.stringify(input) });
  }

  async agentTokens(project: string): Promise<AgentToken[]> {
    return (await this.request<{ tokens: AgentToken[] }>(`/api/v1/projects/${encodeURIComponent(project)}/agent-tokens`)).tokens;
  }

  createAgentToken(project: string, label: string, signal?: AbortSignal): Promise<{ credential: AgentToken; token: string }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/agent-tokens`, {
      method: "POST",
      body: JSON.stringify({ label }),
      signal,
    });
  }

  revokeAgentToken(project: string, id: string): Promise<AgentToken> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/agent-tokens/${encodeURIComponent(id)}/revoke`, {
      method: "POST",
    });
  }

  board(project: string): Promise<Board> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/board`);
  }

  archive(project: string): Promise<Board> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/archive`);
  }

  getCard(project: string, cardId: CardId, signal?: AbortSignal): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}`, { signal });
  }

  cardStatusHistory(project: string, cardId: CardId, signal?: AbortSignal): Promise<{ visits: CardStatusVisit[] }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/status-history`, { signal });
  }

  exportProject(project: string): Promise<unknown> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/export`);
  }

  importStructured(project: string, input: { requestId: string; cards: StructuredImportCard[] }): Promise<{ requestId: string; cardIds: CardId[] }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/imports/structured`, {
      method: "POST", body: JSON.stringify(input),
    });
  }

  createCard(project: string, input: { title: string; lane?: string; externalId?: string }): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards`, { method: "POST", body: JSON.stringify(input) });
  }

  previewMarkdownImport(project: string, source: string): Promise<ImportPreview> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/imports/markdown/preview`, {
      method: "POST",
      body: JSON.stringify({ source }),
    });
  }

  importMarkdown(project: string, input: { source: string; expectedCandidates: ImportCandidate[]; requestId: string }): Promise<{ requestId: string; cardIds: CardId[] }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/imports/markdown`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  updateCardDetails(project: string, cardId: CardId, input: { expectedVersion: number; title?: string; lane?: string; description?: string; tags?: string[]; focused?: boolean }): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/details`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  changeRelationship(project: string, cardId: CardId, input: { expectedVersion: number; action: "set_parent" | "clear_parent" | "add_prerequisite" | "remove_prerequisite"; relatedCardId?: CardId; blocking?: boolean }): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/relationships`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  changeChecklist(project: string, cardId: CardId, input: { expectedVersion: number; action: "add" | "rename" | "set_checked" | "remove"; itemId?: string; text?: string; checked?: boolean }): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/checklist`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  mergeCard(project: string, cardId: CardId, input: { expectedVersion: number; sourceCardId: CardId; sourceExpectedVersion: number; description?: string; tags?: string[] }): Promise<{ card: Card; source: Card }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/merge`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  splitCard(project: string, cardId: CardId, input: { expectedVersion: number; remainingDescription?: string; cards: { title: string; lane?: string; description?: string; tags?: string[] }[] }): Promise<{ card: Card; children: Card[] }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/split`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  overview(project: string): Promise<ProjectOverview> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/overview`);
  }

  searchCards(project: string, filters: { q?: string; status?: Status; lane?: string; tag?: string; before?: string; limit?: number }): Promise<CardsPage> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== "") query.set(key, String(value));
    const suffix = query.size ? `?${query}` : "";
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards${suffix}`);
  }

  activity(project: string, filters: { after?: string; before?: string; limit?: number } = {}): Promise<ActivityPage> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== "") query.set(key, String(value));
    const suffix = query.size ? `?${query}` : "";
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/activity${suffix}`);
  }

  lanes(project: string): Promise<LanesState> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/lanes`);
  }

  reorderLane(project: string, input: { lane: string; beforeLane?: string; expectedRevision: string }): Promise<LanesState> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/lanes/reorder`, { method: "POST", body: JSON.stringify(input) });
  }

  mergeLane(project: string, input: { source: string; target: string; expectedRevision: string }): Promise<LanesState> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/lanes/merge`, { method: "POST", body: JSON.stringify(input) });
  }

  splitLane(project: string, input: { source: string; lane: string; cardIds: CardId[]; expectedRevision: string }): Promise<LanesState> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/lanes/split`, { method: "POST", body: JSON.stringify(input) });
  }

  comments(project: string, cardId: CardId, before?: string): Promise<CommentsPage> {
    const path = `/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/comments`;
    return this.request(before ? `${path}?before=${encodeURIComponent(before)}` : path);
  }

  addComment(project: string, cardId: CardId, body: string, requestId: string): Promise<{ comment: CardComment; card: Card }> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(cardId)}/comments`, {
      method: "POST",
      body: JSON.stringify({ body, requestId }),
    });
  }

  archiveCard(project: string, card: Card): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/archive`, {
      method: "POST",
      body: JSON.stringify({ expectedVersion: card.version }),
    });
  }

  restoreCard(project: string, card: Card): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/restore`, {
      method: "POST",
      body: JSON.stringify({ expectedVersion: card.version }),
    });
  }

  moveCard(project: string, card: Card, status: Status, beforeCardId?: CardId, feedback?: string): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/move`, {
      method: "POST",
      body: JSON.stringify({ status, expectedVersion: card.version, ...(beforeCardId ? { beforeCardId } : {}), ...(feedback ? { feedback } : {}) }),
    });
  }

  reorderCard(project: string, card: Card, beforeCardId?: CardId): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/reorder`, {
      method: "POST",
      body: JSON.stringify({ expectedVersion: card.version, ...(beforeCardId ? { beforeCardId } : {}) }),
    });
  }

  resolveAttention(project: string, card: Card, answer: string): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/attention/resolve`, {
      method: "POST",
      body: JSON.stringify({ answer, expectedVersion: card.version }),
    });
  }
}

async function apiError(response: Response): Promise<ApiError> {
  let problem: ProblemDetails | undefined;
  try {
    problem = await response.json() as ProblemDetails;
  } catch {
    // A proxy failure may not have a JSON body.
  }
  return new ApiError(problem?.detail ?? problem?.title ?? `Request failed (${response.status})`, response.status, problem?.type);
}

function eventBoundary(buffer: string): { index: number; length: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);
  return match ? { index: match.index, length: match[0].length } : null;
}

function parseEvent(frame: string): BoardEvent | null {
  let type = "message";
  const data: string[] = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    const field = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0 ? "" : line.slice(separator + 1).replace(/^ /, "");
    if (field === "event") type = value;
    if (field === "data") data.push(value);
  }
  if (type === "ready" || type === "projects") return { type };
  if (type !== "board") return null;
  try {
    const parsed: unknown = JSON.parse(data.join("\n"));
    const project = typeof parsed === "object" && parsed !== null && "project" in parsed
      ? (parsed as { project?: unknown }).project
      : undefined;
    return typeof project === "string" && project !== "" ? { type: "board", project } : null;
  } catch {
    return null;
  }
}
