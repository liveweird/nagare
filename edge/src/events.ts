import type { Response } from "express";

export type BoardInvalidation =
  | { type: "board"; project: string }
  | { type: "projects" };

interface Subscription {
  authorization: string;
  projects: Set<string>;
  pendingBoards: Set<string>;
  pendingProjects: boolean;
  flushing: boolean;
  response: Response;
  disconnected: AbortSignal;
  heartbeat: NodeJS.Timeout;
}

const MAX_PENDING_BOARDS = 128;
const HEARTBEAT_MS = 15_000;
const AUTHORIZATION_TIMEOUT_MS = 5_000;

export class BoardEventHub {
  readonly #authorize: (authorization: string, signal: AbortSignal) => Promise<Set<string>>;
  readonly #subscriptions = new Set<Subscription>();
  readonly #authorizations = new Set<AbortController>();
  readonly #pendingResponses = new Set<Response>();
  #closed = false;

  constructor(authorize: (authorization: string, signal: AbortSignal) => Promise<Set<string>>) {
    this.#authorize = authorize;
  }

  async subscribe(authorization: string, response: Response, admit: () => boolean): Promise<void> {
    if (this.#closed) {
      response.destroy();
      return;
    }
    const disconnected = new AbortController();
    response.once("close", () => disconnected.abort());
    this.#pendingResponses.add(response);
    let projects: Set<string>;
    try {
      projects = await this.#authorized(authorization, disconnected.signal);
    } finally {
      this.#pendingResponses.delete(response);
    }
    if (this.#closed || response.destroyed || response.writableEnded) {
      response.destroy();
      return;
    }
    if (!admit()) return;
    response.status(200).set({
      "Cache-Control": "no-cache, no-store, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
    });
    response.flushHeaders();

    const subscription: Subscription = {
      authorization,
      projects,
      pendingBoards: new Set(),
      pendingProjects: false,
      flushing: false,
      response,
      disconnected: disconnected.signal,
      heartbeat: setInterval(() => this.#write(subscription, ": keepalive\n\n"), HEARTBEAT_MS),
    };
    this.#subscriptions.add(subscription);
    response.on("close", () => this.#remove(subscription));
    this.#write(subscription, "event: ready\ndata: {}\n\n");
  }

  publish(invalidation: BoardInvalidation): void {
    for (const subscription of this.#subscriptions) {
      if (invalidation.type === "projects") subscription.pendingProjects = true;
      else subscription.pendingBoards.add(invalidation.project);
      if (subscription.pendingBoards.size > MAX_PENDING_BOARDS) {
        this.#remove(subscription);
        subscription.response.end();
        continue;
      }
      void this.#flush(subscription);
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const controller of this.#authorizations) controller.abort();
    for (const response of this.#pendingResponses) response.destroy();
    this.#pendingResponses.clear();
    for (const subscription of [...this.#subscriptions]) {
      this.#remove(subscription);
      subscription.response.destroy();
    }
  }

  async #flush(subscription: Subscription): Promise<void> {
    if (subscription.flushing || !this.#subscriptions.has(subscription)) return;
    subscription.flushing = true;
    try {
      do {
        const pendingBoards = new Set(subscription.pendingBoards);
        subscription.pendingProjects = false;
        subscription.pendingBoards.clear();

        const authorized = await this.#authorized(subscription.authorization, subscription.disconnected);
        if (!this.#subscriptions.has(subscription)) return;
        if (!sameSet(subscription.projects, authorized)) {
          if (!this.#write(subscription, "event: projects\ndata: {}\n\n")) return;
        }
        subscription.projects = authorized;
        for (const project of pendingBoards) {
          if (authorized.has(project) && !this.#write(subscription, `event: board\ndata: ${JSON.stringify({ project })}\n\n`)) return;
        }
      } while (subscription.pendingProjects || subscription.pendingBoards.size > 0);
    } catch {
      this.#remove(subscription);
      subscription.response.destroy();
    } finally {
      subscription.flushing = false;
    }
  }

  #write(subscription: Subscription, frame: string): boolean {
    if (!this.#subscriptions.has(subscription) || subscription.response.writableEnded) return false;
    if (subscription.response.write(frame)) return true;
    this.#remove(subscription);
    subscription.response.destroy();
    return false;
  }

  async #authorized(authorization: string, disconnected?: AbortSignal): Promise<Set<string>> {
    if (this.#closed) throw new Error("The event hub is closed");
    const controller = new AbortController();
    this.#authorizations.add(controller);
    const signals = [controller.signal, AbortSignal.timeout(AUTHORIZATION_TIMEOUT_MS)];
    if (disconnected) signals.push(disconnected);
    try {
      return await this.#authorize(authorization, AbortSignal.any(signals));
    } finally {
      this.#authorizations.delete(controller);
    }
  }

  #remove(subscription: Subscription): void {
    if (!this.#subscriptions.delete(subscription)) return;
    clearInterval(subscription.heartbeat);
  }
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}
