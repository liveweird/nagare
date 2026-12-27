import type { Board, Card, Project, Status } from "./types";

interface ProblemDetails {
  detail?: string;
  title?: string;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export class NagareApi {
  constructor(private readonly token: string) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(path, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
    if (!response.ok) {
      let problem: ProblemDetails | undefined;
      try {
        problem = await response.json() as ProblemDetails;
      } catch {
        // A proxy failure may not have a JSON body.
      }
      throw new ApiError(problem?.detail ?? problem?.title ?? `Request failed (${response.status})`, response.status);
    }
    return response.json() as Promise<T>;
  }

  async listProjects(): Promise<Project[]> {
    return (await this.request<{ projects: Project[] }>("/api/v1/projects")).projects;
  }

  createProject(input: Project): Promise<Project> {
    return this.request("/api/v1/projects", { method: "POST", body: JSON.stringify(input) });
  }

  board(project: string): Promise<Board> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/board`);
  }

  createCard(project: string, input: { title: string; lane?: string }): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards`, { method: "POST", body: JSON.stringify(input) });
  }

  moveCard(project: string, card: Card, status: Status, beforeCardId?: string): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/move`, {
      method: "POST",
      body: JSON.stringify({ status, expectedVersion: card.version, ...(beforeCardId ? { beforeCardId } : {}) }),
    });
  }

  requestAttention(project: string, card: Card, question: string, blocking: boolean): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/attention`, {
      method: "POST",
      body: JSON.stringify({ question, blocking, expectedVersion: card.version }),
    });
  }

  resolveAttention(project: string, card: Card, answer: string): Promise<Card> {
    return this.request(`/api/v1/projects/${encodeURIComponent(project)}/cards/${encodeURIComponent(card.id)}/attention/resolve`, {
      method: "POST",
      body: JSON.stringify({ answer, expectedVersion: card.version }),
    });
  }
}
