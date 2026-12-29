import { existsSync } from "node:fs";
import { join } from "node:path";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { localhostAllowedOrigins } from "@modelcontextprotocol/server";
import express, { type NextFunction, type Request, type Response } from "express";
import { BackendClient, BackendError } from "./backend.js";
import { BROWSER_SESSION_PATH, browserSessionRequested, type BrowserSessions } from "./browser-sessions.js";
import { BoardEventHub, type BoardInvalidation } from "./events.js";
import { createNagareMcpHandler } from "./mcp.js";

export interface EdgeConfig {
  apiOrigin: string;
  webRoot: string;
  fetchImpl?: typeof fetch;
  browserSessions?: BrowserSessions;
}

export function createApp(config: EdgeConfig) {
  const fetchImpl = config.fetchImpl ?? fetch;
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
  const mcpHandler = createNagareMcpHandler(config.apiOrigin, fetchImpl, publish);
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
    try {
      const upstream = await fetchImpl(new URL("/healthz", config.apiOrigin), {
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(1_500),
      });
      const body = await upstream.text();
      if (!upstream.ok) throw new Error(`Nagare API health check returned HTTP ${upstream.status}`);
      const health = JSON.parse(body) as { status?: unknown };
      if (health.status !== "ok") throw new Error("Nagare API health check returned an unexpected response");
      response.json({ status: "ok" });
    } catch (error) {
      response.status(503).type("application/problem+json").json({
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        detail: error instanceof Error ? error.message : "The Nagare API is not ready",
      });
    }
  });

  app.all("/mcp", requireAgentSession(config.apiOrigin, fetchImpl), (request, response) => {
    void nodeMcpHandler(request, response, request.body);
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
      await eventHub.subscribe(authorization ?? "", response);
    } catch (error) {
      if (response.destroyed || response.writableEnded) return;
      if (error instanceof BackendError) {
        if (error.status === 401) response.setHeader("WWW-Authenticate", "Bearer");
        response.status(error.status).type("application/problem+json").json(error.body);
        return;
      }
      response.status(502).type("application/problem+json").json({
        type: "about:blank",
        title: "Bad Gateway",
        status: 502,
        detail: session === undefined && error instanceof Error ? error.message : "The Nagare API could not be reached",
      });
    }
  });

  app.use("/api/v1", async (request, response) => {
    const credentials = apiCredentials(config.browserSessions, request, response);
    if (credentials === undefined) return;
    const { authorization, session } = credentials;
    try {
      const body = request.body === undefined ? undefined : JSON.stringify(request.body);
      const accept = request.header("accept");
      const upstream = await backend.relay(request.originalUrl, {
        method: request.method,
        ...(authorization === undefined ? {} : { authorization }),
        ...(accept === undefined ? {} : { accept }),
        ...(body === undefined ? {} : { body, contentType: "application/json" }),
      });
      response.status(upstream.status);
      upstream.headers.forEach((value, name) => response.setHeader(name, value));
      if (session !== undefined) response.setHeader("Cache-Control", "no-store");
      const bytes = Buffer.from(await upstream.arrayBuffer());
      response.send(bytes);
    } catch (error) {
      response.status(502).type("application/problem+json").json({
        type: "about:blank",
        title: "Bad Gateway",
        status: 502,
        detail: session === undefined && error instanceof Error ? error.message : "The Nagare API could not be reached",
      });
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
    try {
      const session = await new BackendClient(apiOrigin, authorization, fetchImpl).session(AbortSignal.timeout(5_000));
      if (session.actor !== "agent" || typeof session.project !== "string") {
        invalidMcpToken(response);
        return;
      }
      next();
    } catch (error) {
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
    }
  };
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
