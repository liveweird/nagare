import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { localhostAllowedOrigins } from "@modelcontextprotocol/server";
import express, { type NextFunction, type Request, type Response } from "express";
import { BackendClient, BackendError } from "./backend.js";
import { BoardEventHub, type BoardInvalidation } from "./events.js";
import { createNagareMcpHandler } from "./mcp.js";

export interface EdgeConfig {
  apiOrigin: string;
  agentToken: string;
  webRoot: string;
  fetchImpl?: typeof fetch;
}

export function createApp(config: EdgeConfig) {
  if (config.agentToken.length < 16) throw new Error("NAGARE_AGENT_TOKEN must contain at least 16 characters");

  const fetchImpl = config.fetchImpl ?? fetch;
  const app = createMcpExpressApp({
    host: "0.0.0.0",
    allowedHosts: ["localhost", "127.0.0.1", "::1"],
    allowedOrigins: localhostAllowedOrigins(),
  });
  const eventHub = new BoardEventHub(async (authorization, signal) => {
    const result = await new BackendClient(config.apiOrigin, authorization, fetchImpl).listProjects(signal);
    return new Set(result.projects.map(project => project.slug));
  });
  const publish = (invalidation: BoardInvalidation) => eventHub.publish(invalidation);
  const backend = new BackendClient(config.apiOrigin, "", fetchImpl, publish);
  const mcpHandler = createNagareMcpHandler(config.apiOrigin, config.agentToken, fetchImpl, publish);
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

  app.all("/mcp", requireAgentToken(config.agentToken), (request, response) => {
    void nodeMcpHandler(request, response, request.body);
  });

  app.head("/api/v1/events", (_request, response) => {
    response.setHeader("Allow", "GET");
    response.sendStatus(405);
  });

  app.get("/api/v1/events", async (request, response) => {
    try {
      await eventHub.subscribe(request.header("authorization") ?? "", response);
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
        detail: error instanceof Error ? error.message : "The Nagare API could not be reached",
      });
    }
  });

  app.use("/api/v1", async (request, response) => {
    try {
      const body = request.body === undefined ? undefined : JSON.stringify(request.body);
      const authorization = request.header("authorization");
      const accept = request.header("accept");
      const upstream = await backend.relay(request.originalUrl, {
        method: request.method,
        ...(authorization === undefined ? {} : { authorization }),
        ...(accept === undefined ? {} : { accept }),
        ...(body === undefined ? {} : { body, contentType: "application/json" }),
      });
      response.status(upstream.status);
      upstream.headers.forEach((value, name) => response.setHeader(name, value));
      const bytes = Buffer.from(await upstream.arrayBuffer());
      response.send(bytes);
    } catch (error) {
      response.status(502).type("application/problem+json").json({
        type: "about:blank",
        title: "Bad Gateway",
        status: 502,
        detail: error instanceof Error ? error.message : "The Nagare API could not be reached",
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
      eventHub.close();
      await mcpHandler.close();
    })(),
  };
}

function requireAgentToken(expectedToken: string) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const authorization = request.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    if (!safeEqual(token, expectedToken)) {
      response.setHeader("WWW-Authenticate", 'Bearer realm="Nagare MCP", error="invalid_token"');
      response.status(401).json({ error: "invalid_token" });
      return;
    }
    next();
  };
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

function safeEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}
