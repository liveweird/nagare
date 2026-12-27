import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { createApp } from "../src/app.js";

const agentToken = "test-agent-token-is-long-enough";
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  })));
});

test("serves health and the single-page application", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  await writeFile(join(webRoot, "index.html"), "<h1>Nagare</h1>");
  const api = express();
  api.get("/healthz", (_request, response) => response.json({ status: "ok" }));
  const { origin } = await startEdge(webRoot, await listen(api));

  const health = await fetch(`${origin}/healthz`);
  assert.deepEqual(await health.json(), { status: "ok" });

  const page = await fetch(`${origin}/boards/example`, { headers: { accept: "text/html" } });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Nagare/);
});

test("reports unavailable until the Blood API is healthy", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const api = express();
  api.get("/healthz", (_request, response) => response.status(503).json({ status: "starting" }));
  const { origin } = await startEdge(webRoot, await listen(api));
  const response = await fetch(`${origin}/healthz`);
  assert.equal(response.status, 503);
});

test("rejects a browser request from a non-loopback origin", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, "http://127.0.0.1:9");
  const response = await fetch(`${origin}/healthz`, { headers: { origin: "https://attacker.example" } });
  assert.equal(response.status, 403);
});

test("rejects a loopback Origin that does not match the requested origin", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, "http://127.0.0.1:9");
  const response = await fetch(`${origin}/healthz`, { headers: { origin: "http://localhost:8080" } });
  assert.equal(response.status, 403);
});

test("rejects a non-loopback Host header", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, "http://127.0.0.1:9");
  const status = await requestStatus(origin, { host: "attacker.example" });
  assert.equal(status, 403);
});

test("relays browser API authorization to the fixed backend", async () => {
  const received: { authorization: string | undefined; path: string | undefined } = {
    authorization: undefined,
    path: undefined,
  };
  const api = express();
  api.get("/api/v1/projects", (request, response) => {
    received.authorization = request.header("authorization");
    received.path = request.path;
    response.json({ projects: [] });
  });
  const apiOrigin = await listen(api);
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, apiOrigin);

  const response = await fetch(`${origin}/api/v1/projects`, {
    headers: { authorization: "Bearer owner-secret" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { projects: [] });
  assert.equal(received.authorization, "Bearer owner-secret");
  assert.equal(received.path, "/api/v1/projects");
});

test("requires the configured agent token before MCP dispatch", async () => {
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, "http://127.0.0.1:9");
  const request = {
    method: "tools/list",
    jsonrpc: "2.0",
    id: 1,
  };

  const denied = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  assert.equal(denied.status, 401);

  const allowed = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${agentToken}`,
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify(request),
  });
  assert.equal(allowed.status, 200);
  const body = await readMcpJson(allowed) as { result?: { tools?: { name: string }[] } };
  assert.deepEqual(body.result?.tools?.map(tool => tool.name), [
    "list_projects",
    "list_cards",
    "create_card",
    "start_card",
    "request_attention",
  ]);
});

test("forwards the verified agent token when a tool calls the API", async () => {
  let authorization: string | undefined;
  const api = express();
  api.get("/api/v1/projects", (request, response) => {
    authorization = request.header("authorization");
    response.json({ projects: [{ slug: "nagare", name: "Nagare" }] });
  });
  const apiOrigin = await listen(api);
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, apiOrigin);

  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${agentToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      method: "tools/call",
      jsonrpc: "2.0",
      id: 2,
      params: { name: "list_projects", arguments: {} },
    }),
  });
  assert.equal(response.status, 200);
  const body = await readMcpJson(response) as { result?: { structuredContent?: unknown } };
  assert.deepEqual(body.result?.structuredContent, { projects: [{ slug: "nagare", name: "Nagare" }] });
  assert.equal(authorization, `Bearer ${agentToken}`);
});

async function startEdge(webRoot: string, apiOrigin: string): Promise<{ origin: string }> {
  const edge = createApp({ apiOrigin, agentToken, webRoot });
  return { origin: await listen(edge.app, edge.close) };
}

async function listen(app: express.Express, onClose?: () => Promise<void>): Promise<string> {
  const server = createServer(app);
  if (onClose) server.on("close", () => void onClose());
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

async function readMcpJson(response: globalThis.Response): Promise<unknown> {
  const responseText = await response.text();
  const responseJson = responseText.startsWith("event:")
    ? responseText.split("\n").find(line => line.startsWith("data: "))?.slice("data: ".length)
    : responseText;
  assert.ok(responseJson);
  return JSON.parse(responseJson) as unknown;
}

async function requestStatus(origin: string, headers: Record<string, string>): Promise<number | undefined> {
  const url = new URL("/healthz", origin);
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: url.hostname, port: url.port, path: url.pathname, headers }, response => {
      response.resume();
      response.on("end", () => resolve(response.statusCode));
    });
    request.on("error", reject);
    request.end();
  });
}
