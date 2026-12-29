import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { chmod } from "node:fs/promises";
import { createServer } from "node:net";
import type { CookieOptions, Request, Response } from "express";

export const BROWSER_SESSION_PATH = "/api/v1/browser-session";
const PROOF_HEADER = "x-nagare-browser";
const SECRET_FORMAT = /^[a-f0-9]{64}$/;
const TICKET_AGE_MS = 60_000;
const SESSION_AGE_MS = 8 * 60 * 60 * 1_000;
const MAX_TICKETS = 64;
const MAX_SESSIONS = 64;
// Safari rejects Secure cookies on HTTP loopback. Cookie access requires the
// exact loopback Host, same-origin browser metadata, and the companion proof.
const COOKIE_OPTIONS: CookieOptions = {
  httpOnly: true,
  sameSite: "strict",
  path: "/api/v1",
};

interface BrowserSession {
  proof: string;
  expiresAt: number;
  controller: AbortController;
  timer: NodeJS.Timeout;
}

export class BrowserSessions {
  readonly authorization: string;
  readonly #origin: URL;
  readonly #cookieName: string;
  readonly #tickets = new Map<string, number>();
  readonly #sessions = new Map<string, BrowserSession>();

  constructor(port: number, ownerToken: string) {
    this.#origin = new URL(`http://127.0.0.1:${port}`);
    this.#cookieName = `nagare_browser_${port}`;
    this.authorization = `Bearer ${ownerToken}`;
  }

  issueTicket(): string {
    const oldest = this.#tickets.keys().next().value;
    if (this.#tickets.size >= MAX_TICKETS && oldest !== undefined) this.#tickets.delete(oldest);
    const ticket = randomBytes(32).toString("hex");
    this.#tickets.set(ticket, Date.now() + TICKET_AGE_MS);
    return ticket;
  }

  handle(request: Request, response: Response): void {
    response.setHeader("Cache-Control", "no-store");
    const proof = this.#browserProof(request, response);
    if (proof === undefined) return;
    const id = this.#sessionId(request);
    if (request.method === "DELETE") {
      if (id !== undefined && this.#getSession(id, proof) !== undefined) this.#revoke(id);
      response.clearCookie(this.#cookieName, COOKIE_OPTIONS).sendStatus(204);
      return;
    }
    if (request.method === "GET") {
      if (this.#getSession(id, proof) === undefined) unauthorized(response);
      else response.sendStatus(204);
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "GET, POST, DELETE");
      response.sendStatus(405);
      return;
    }

    const ticket: unknown = request.body?.ticket;
    if (!request.is("application/json") || typeof ticket !== "string" || !SECRET_FORMAT.test(ticket)) {
      unauthorized(response);
      return;
    }
    const expiresAt = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (expiresAt === undefined || expiresAt <= Date.now()) {
      unauthorized(response);
      return;
    }
    if (id !== undefined) this.#revoke(id);
    response.cookie(this.#cookieName, this.#startSession(proof), { ...COOKIE_OPTIONS, maxAge: SESSION_AGE_MS });
    response.sendStatus(204);
  }

  authenticate(request: Request, response: Response): AbortSignal | undefined {
    response.setHeader("Cache-Control", "no-store");
    const proof = this.#browserProof(request, response);
    if (proof === undefined) return undefined;
    const session = this.#getSession(this.#sessionId(request), proof);
    if (session === undefined) unauthorized(response);
    return session?.controller.signal;
  }

  close(): void {
    for (const id of this.#sessions.keys()) this.#revoke(id);
    this.#tickets.clear();
  }

  #browserProof(request: Request, response: Response): string | undefined {
    const origin = request.header("origin");
    const safeMethod = request.method === "GET" || request.method === "HEAD";
    if (request.header("host") !== this.#origin.host || request.header("sec-fetch-site") !== "same-origin" ||
        (origin !== undefined || !safeMethod) && origin !== this.#origin.origin) {
      response.status(403).json({ error: "invalid_origin" });
      return undefined;
    }
    const proof = request.header(PROOF_HEADER);
    if (proof === undefined || !SECRET_FORMAT.test(proof)) {
      unauthorized(response);
      return undefined;
    }
    return proof;
  }

  #sessionId(request: Request): string | undefined {
    const prefix = `${this.#cookieName}=`;
    const values = request.header("cookie")?.split(";").map(cookie => cookie.trim()).filter(cookie => cookie.startsWith(prefix));
    if (values?.length !== 1) return undefined;
    const id = values[0]?.slice(prefix.length);
    return id !== undefined && SECRET_FORMAT.test(id) ? id : undefined;
  }

  #getSession(id: string | undefined, proof: string): BrowserSession | undefined {
    if (id === undefined) return undefined;
    const session = this.#sessions.get(id);
    if (session === undefined) return undefined;
    if (session.expiresAt <= Date.now()) {
      this.#revoke(id);
      return undefined;
    }
    return timingSafeEqual(Buffer.from(session.proof, "hex"), Buffer.from(proof, "hex")) ? session : undefined;
  }

  #startSession(proof: string): string {
    const oldest = this.#sessions.keys().next().value;
    if (this.#sessions.size >= MAX_SESSIONS && oldest !== undefined) this.#revoke(oldest);
    const id = randomBytes(32).toString("hex");
    this.#sessions.set(id, {
      proof,
      expiresAt: Date.now() + SESSION_AGE_MS,
      controller: new AbortController(),
      timer: setTimeout(() => this.#revoke(id), SESSION_AGE_MS).unref(),
    });
    return id;
  }

  #revoke(id: string): void {
    const session = this.#sessions.get(id);
    if (session === undefined) return;
    this.#sessions.delete(id);
    clearTimeout(session.timer);
    session.controller.abort();
  }
}

export function browserSessionRequested(request: Request): boolean {
  return request.header("authorization") === undefined && request.header(PROOF_HEADER) !== undefined;
}

export async function listenForBrowserTickets(path: string, sessions: BrowserSessions) {
  const listener = createServer(socket => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5_000, () => socket.destroy());
    socket.end(`${sessions.issueTicket()}\n`);
  });
  const ready = once(listener, "listening");
  listener.listen(path);
  await ready;
  // The socket lives in the gateway's private, node-owned tmpfs directory.
  try {
    await chmod(path, 0o600);
  } catch (error) {
    listener.close();
    throw error;
  }
  return listener;
}

function unauthorized(response: Response): void {
  response.status(401).type("application/problem+json").json({
    type: "about:blank",
    title: "Unauthorized",
    status: 401,
    detail: "The browser session is unavailable or expired. Run make open to sign in.",
  });
}
