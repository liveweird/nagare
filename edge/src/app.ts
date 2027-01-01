import { existsSync } from "node:fs";
import { join } from "node:path";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { localhostAllowedOrigins } from "@modelcontextprotocol/server";
import express, { type NextFunction, type Request, type Response } from "express";
import { BackendClient, BackendError, UPSTREAM_TIMEOUT_MS } from "./backend.js";
import { BROWSER_SESSION_PATH, browserSessionRequested, type BrowserSessions } from "./browser-sessions.js";
import { BoardEventHub, type BoardInvalidation } from "./events.js";
import { createNagareMcpHandler } from "./mcp.js";
import { StreamQuota } from "./stream-quota.js";

export interface EdgeConfig {
  apiOrigin: string;
  webRoot: string;
  fetchImpl?: typeof fetch;
  browserSessions?: BrowserSessions;
  upstreamTimeoutMs?: number;
  maxStreamsPerCredential?: number;
}

export function createApp(config: EdgeConfig) {
  const fetchImpl = config.fetchImpl ?? fetch;
  const upstreamTimeoutMs = config.upstreamTimeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const streams = new StreamQuota(config.maxStreamsPerCredential ?? 8);
  const app = createMcpExpressApp({
    host: "0.0.0.0",
    allowedHosts: ["localhost", "127.0.0.1", "::1"],
    allowedOrigins: localhostAllowedOrigins(),
    jsonLimit: "5mb",
  });
  const eventHub = new BoardEventHub(async (authorization, signal) => {
    const result = await new BackendClient(config.apiOrigin, authorization, fetchImpl).listProjects(signal);
    return new Set(result.projects.map(project => project.slug));
  });
  const publish = (invalidation: BoardInvalidation) => eventHub.publish(invalidation);
  const backend = new BackendClient(config.apiOrigin, "", fetchImpl, publish);
  const mcpHandler = createNagareMcpHandler(config.apiOrigin, fetchImpl, publish, upstreamTimeoutMs);
  const nodeMcpHandler = toNodeHandler(mcpHandler);

  app.use((_request, response, next) => {
    response.set({
      "Content-Security-Policy": "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  app.use(requireSameLoopbackOrigin);

  app.get("/healthz", async (_request, response) => {
    response.setHeader("Cache-Control", "no-store");
    try {
      const upstream = await fetchImpl(new URL("/healthz", config.apiOrigin), {
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(1_500),
      });
      const health = await upstream.json() as { status?: unknown } | null;
      if (upstream.ok && health?.status === "ok") {
        response.json({ status: "ok" });
        return;
      }
    } catch {
      // The public response is the same if the backend times out or returns invalid JSON.
    }
    response.status(503).type("application/problem+json").json({
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: "The Nagare API is not ready",
    });
  });

  app.all("/mcp", requireAgentSession(config.apiOrigin, fetchImpl), async (request, response) => {
    if (request.method === "POST" && isMcpStream(request.body) &&
      !streams.reserve(request.header("authorization") ?? "", response)) return;
    try {
      await nodeMcpHandler(request, response, request.body);
    } catch {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) response.destroy();
      else upstreamFailure(response, 502);
    }
  });

  app.all(BROWSER_SESSION_PATH, (request, response) => {
    if (config.browserSessions === undefined) {
      response.setHeader("Cache-Control", "no-store");
      response.sendStatus(404);
      return;
    }
    config.browserSessions.handle(request, response);
  });
  // Avoid propagating a parser error that could quote part of the ticket body.
  app.use(BROWSER_SESSION_PATH, (error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    const status = (error as { status?: unknown } | null)?.status;
    response.setHeader("Cache-Control", "no-store");
    response.sendStatus(status === 400 || status === 413 || status === 415 ? status : 500);
  });

  app.head("/api/v1/events", (_request, response) => {
    response.setHeader("Allow", "GET");
    response.sendStatus(405);
  });

  app.get("/api/v1/events", async (request, response) => {
    const credentials = apiCredentials(config.browserSessions, request, response);
    if (credentials === undefined) return;
    const { authorization, session } = credentials;
    if (session !== undefined) {
      const disconnect = () => response.destroy();
      session.addEventListener("abort", disconnect, { once: true });
      response.once("close", () => session.removeEventListener("abort", disconnect));
    }
    try {
      await eventHub.subscribe(authorization ?? "", response, () => streams.reserve(authorization ?? "", response));
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      if (error instanceof BackendError) {
        if (error.status === 401) response.setHeader("WWW-Authenticate", "Bearer");
        response.status(error.status).type("application/problem+json").json(error.body);
        return;
      }
      upstreamFailure(response, 502);
    }
  });

  app.use("/api/v1", async (request, response) => {
    const credentials = apiCredentials(config.browserSessions, request, response);
    if (credentials === undefined) return;
    const { authorization, session } = credentials;
    const disconnected = watchDisconnect(response);
    const deadline = AbortSignal.timeout(upstreamTimeoutMs);
    const signal = AbortSignal.any(session === undefined
      ? [disconnected.signal, deadline]
      : [disconnected.signal, deadline, session]);
    try {
      const body = request.body === undefined ? undefined : JSON.stringify(request.body);
      const accept = request.header("accept");
      const upstream = await backend.relay(request.originalUrl, {
        method: request.method,
        ...(authorization === undefined ? {} : { authorization }),
        ...(accept === undefined ? {} : { accept }),
        ...(body === undefined ? {} : { body, contentType: "application/json" }),
        signal,
      });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      signal.throwIfAborted();
      response.status(upstream.status);
      upstream.headers.forEach((value, name) => response.setHeader(name, value));
      if (session !== undefined) response.setHeader("Cache-Control", "no-store");
      response.send(bytes);
    } catch {
      if (response.destroyed || response.writableEnded) return;
      if (session?.aborted) response.destroy();
      else upstreamFailure(response, deadline.aborted ? 504 : 502);
    } finally {
      disconnected.stop();
    }
  });

  app.use(express.static(config.webRoot, { dotfiles: "deny", fallthrough: true, index: "index.html" }));
  app.use((request, response, next) => {
    if (request.method !== "GET" || !request.accepts("html")) return next();
    const indexPath = join(config.webRoot, "index.html");
    if (!existsSync(indexPath)) return next();
    return response.sendFile(indexPath);
  });

  app.use((_request, response) => {
    response.status(404).type("application/problem+json").json({
      type: "about:blank",
      title: "Not Found",
      status: 404,
    });
  });

  let closePromise: Promise<void> | undefined;
  return {
    app,
    close: () => closePromise ??= (async () => {
      config.browserSessions?.close();
      eventHub.close();
      streams.close();
      await mcpHandler.close();
    })(),
  };
}

function apiCredentials(browser: BrowserSessions | undefined, request: Request, response: Response):
  { authorization: string | undefined; session?: AbortSignal } | undefined {
  if (browser === undefined || !browserSessionRequested(request)) {
    return { authorization: request.header("authorization") };
  }
  const session = browser.authenticate(request, response);
  return session === undefined ? undefined : { authorization: browser.authorization, session };
}

function requireAgentSession(apiOrigin: string, fetchImpl: typeof fetch) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const authorization = request.header("authorization");
    if (authorization === undefined || !authorization.startsWith("Bearer ") || authorization.length === "Bearer ".length) {
      invalidMcpToken(response);
      return;
    }
    const disconnected = watchDisconnect(response);
    try {
      const signal = AbortSignal.any([disconnected.signal, AbortSignal.timeout(5_000)]);
      const session = await new BackendClient(apiOrigin, authorization, fetchImpl).session(signal);
      if (response.destroyed || response.writableEnded) return;
      if (session.actor !== "agent" || typeof session.project !== "string") {
        invalidMcpToken(response);
        return;
      }
      next();
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      if (error instanceof BackendError && error.status === 401) {
        invalidMcpToken(response);
        return;
      }
      response.status(502).type("application/problem+json").json({
        type: "about:blank",
        title: "Bad Gateway",
        status: 502,
        detail: "The Nagare API could not validate the MCP credential",
      });
    } finally {
      disconnected.stop();
    }
  };
}

function watchDisconnect(response: Response) {
  const disconnected = new AbortController();
  const onClose = () => disconnected.abort();
  if (response.destroyed || response.writableEnded) onClose();
  else response.once("close", onClose);
  return { signal: disconnected.signal, stop: () => { response.off("close", onClose); } };
}

function isMcpStream(body: unknown): boolean {
  if (typeof body !== "object" || body === null || !("method" in body)) return false;
  return body.method === "events/stream" || body.method === "subscriptions/listen";
}

function upstreamFailure(response: Response, status: 502 | 504): void {
  response.setHeader("Cache-Control", "no-store");
  response.status(status).type("application/problem+json").json({
    type: "about:blank",
    title: status === 504 ? "Gateway Timeout" : "Bad Gateway",
    status,
    detail: status === 504 ? "The Nagare API did not respond in time" : "The Nagare API could not be reached",
  });
}

function invalidMcpToken(response: Response): void {
  response.setHeader("WWW-Authenticate", 'Bearer realm="Nagare MCP", error="invalid_token"');
  response.status(401).json({ error: "invalid_token" });
}

function requireSameLoopbackOrigin(request: Request, response: Response, next: NextFunction): void {
  const origin = request.header("origin");
  if (origin === undefined) {
    next();
    return;
  }
  const expectedOrigin = `http://${request.header("host") ?? ""}`;
  if (origin !== expectedOrigin) {
    response.status(403).json({ error: "invalid_origin" });
    return;
  }
  next();
}
