import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { createApp } from "../src/app.js";
import { BackendClient } from "../src/backend.js";
import type { BoardInvalidation } from "../src/events.js";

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

test("forwards cache policy for one-time agent token responses", async () => {
  const api = express();
  api.use(express.json());
  api.post("/api/v1/projects/:project/agent-tokens", (_request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.status(201).json({ id: "7", token: "one-time-token-value" });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));
  const response = await fetch(`${origin}/api/v1/projects/nagare/agent-tokens`, {
    method: "POST",
    headers: { authorization: "Bearer owner-secret", "content-type": "application/json" },
    body: JSON.stringify({ label: "local coding agent" }),
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("requires a Blood-verified agent session before MCP dispatch", async () => {
  const ownerToken = "test-owner-token-is-long-enough";
  const api = express();
  let sessionRequests = 0;
  api.get("/api/v1/session", (request, response) => {
    sessionRequests += 1;
    if (request.header("authorization") === `Bearer ${agentToken}`) {
      response.json({ actor: "agent", project: "nagare" });
      return;
    }
    if (request.header("authorization") === `Bearer ${ownerToken}`) {
      response.json({ actor: "owner", project: null });
      return;
    }
    response.status(401).json({ title: "Unauthorized", status: 401 });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));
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
  assert.match(denied.headers.get("www-authenticate") ?? "", /invalid_token/);
  assert.equal(sessionRequests, 0);

  const nonBearer = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Basic ${agentToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  assert.equal(nonBearer.status, 401);
  assert.equal(sessionRequests, 0);

  const invalid = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer invalid-agent-token",
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  assert.equal(invalid.status, 401);
  assert.match(invalid.headers.get("www-authenticate") ?? "", /invalid_token/);

  const owner = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${ownerToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  assert.equal(owner.status, 401);
  assert.match(owner.headers.get("www-authenticate") ?? "", /invalid_token/);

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
    "list_comments",
    "add_comment",
    "create_card",
    "update_card_details",
    "start_card",
    "request_attention",
  ]);
  assert.equal(sessionRequests, 3);
});

test("fails closed without exposing details when session validation fails upstream", async () => {
  const api = express();
  api.get("/api/v1/session", (_request, response) => {
    response.status(503).json({ detail: "database password should not escape" });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));
  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${agentToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ method: "tools/list", jsonrpc: "2.0", id: 1 }),
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    type: "about:blank",
    title: "Bad Gateway",
    status: 502,
    detail: "The Nagare API could not validate the MCP credential",
  });
});

test("lists and adds card comments through the scoped MCP backend", async () => {
  let listAuthorization: string | undefined;
  let listBefore: string | undefined;
  let addedAuthorization: string | undefined;
  let addedBody: unknown;
  const createdAt = "2026-12-28T05:30:00.000Z";
  const api = express();
  api.use(express.json());
  allowAgentSessions(api);
  api.get("/api/v1/projects/:project/cards/:id/comments", (request, response) => {
    listAuthorization = request.header("authorization");
    listBefore = typeof request.query.before === "string" ? request.query.before : undefined;
    response.json({
      comments: [{ id: "41", body: "Most recent", author: "owner", createdAt }],
      nextBefore: "41",
    });
  });
  api.post("/api/v1/projects/:project/cards/:id/comments", (request, response) => {
    addedAuthorization = request.header("authorization");
    addedBody = request.body;
    response.status(201).json({
      comment: { id: "42", body: request.body.body, author: "agent", createdAt },
      card: {
        id: request.params.id,
        title: "Commented card",
        lane: "General",
        description: "",
        tags: [],
        commentCount: 2,
        archivedAt: null,
        status: "in_progress",
        rank: 1,
        version: 3,
        attention: null,
      },
    });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));

  const listed = await callTool(origin, "list_comments", { project: "nagare", cardId: "card/one", before: "42" }, 20);
  assert.deepEqual(listed, {
    comments: [{ id: "41", body: "Most recent", author: "owner", createdAt }],
    nextBefore: "41",
  });
  assert.equal(listAuthorization, `Bearer ${agentToken}`);
  assert.equal(listBefore, "42");

  const unicodeBody = ` ${"😀".repeat(4_000)} `;
  const added = await callTool(origin, "add_comment", {
    project: "nagare",
    cardId: "card/one",
    body: unicodeBody,
    requestId: "comment.retry-1",
  }, 21) as { comment?: { body?: string }; card?: { commentCount?: number } };
  assert.equal(Array.from(added.comment?.body ?? "").length, 4_000);
  assert.equal(added.card?.commentCount, 2);
  assert.equal(addedAuthorization, `Bearer ${agentToken}`);
  assert.deepEqual(addedBody, { body: "😀".repeat(4_000), requestId: "comment.retry-1" });
});

test("validates and forwards each request's exact agent credential", async () => {
  const secondAgentToken = "another-project-agent-token";
  const sessionAuthorizations: (string | undefined)[] = [];
  const toolAuthorizations: (string | undefined)[] = [];
  const api = express();
  api.get("/api/v1/session", (request, response) => {
    sessionAuthorizations.push(request.header("authorization"));
    response.json({
      actor: "agent",
      project: request.header("authorization") === `Bearer ${agentToken}` ? "nagare" : "other",
    });
  });
  api.get("/api/v1/projects", (request, response) => {
    toolAuthorizations.push(request.header("authorization"));
    response.json({ projects: [{ slug: "nagare", name: "Nagare" }] });
  });
  const apiOrigin = await listen(api);
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, apiOrigin);

  for (const [id, token] of [agentToken, secondAgentToken].entries()) {
    const response = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        method: "tools/call",
        jsonrpc: "2.0",
        id: id + 2,
        params: { name: "list_projects", arguments: {} },
      }),
    });
    assert.equal(response.status, 200);
    const body = await readMcpJson(response) as { result?: { structuredContent?: unknown } };
    assert.deepEqual(body.result?.structuredContent, { projects: [{ slug: "nagare", name: "Nagare" }] });
  }
  assert.deepEqual(sessionAuthorizations, [`Bearer ${agentToken}`, `Bearer ${secondAgentToken}`]);
  assert.deepEqual(toolAuthorizations, [`Bearer ${agentToken}`, `Bearer ${secondAgentToken}`]);
});

test("streams authorized invalidations for HTTP and MCP writes", async () => {
  const ownerToken = "owner-token-is-also-long-enough";
  const projects = new Map([
    ["nagare", "Nagare"],
    ["private", "Private"],
  ]);
  let nextCardId = 1;
  const api = express();
  api.use(express.json());
  allowAgentSessions(api);
  api.get("/api/v1/projects", (request, response) => {
    const visible = request.header("authorization") === `Bearer ${agentToken}`
      ? [["nagare", "Nagare"]]
      : [...projects];
    response.json({ projects: visible.map(([slug, name]) => ({ slug, name })) });
  });
  api.post("/api/v1/projects", (request, response) => {
    projects.set(request.body.slug, request.body.name);
    response.status(201).json(request.body);
  });
  api.post("/api/v1/projects/:project/cards", (request, response) => {
    if (request.body.title === "Rejected") {
      response.status(409).json({ title: "Conflict", status: 409 });
      return;
    }
    response.status(201).json({
      id: String(nextCardId++),
      title: request.body.title,
      lane: request.body.lane ?? "General",
      description: request.body.description ?? "",
      tags: request.body.tags ?? [],
      commentCount: 0,
      archivedAt: null,
      status: "new",
      rank: nextCardId,
      version: 1,
      attention: null,
    });
  });
  api.post("/api/v1/projects/:project/cards/:id/details", (request, response) => {
    response.json({
      id: request.params.id,
      title: "From MCP",
      lane: "General",
      description: request.body.description,
      tags: request.body.tags,
      commentCount: 0,
      archivedAt: null,
      status: "new",
      rank: 1,
      version: request.body.expectedVersion + 1,
      attention: null,
    });
  });

  const apiOrigin = await listen(api);
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, apiOrigin);
  const ownerEvents = await openEvents(origin, ownerToken);
  const agentEvents = await openEvents(origin, agentToken);
  try {
    assert.deepEqual(await ownerEvents.next(), { event: "ready", data: {} });
    assert.deepEqual(await agentEvents.next(), { event: "ready", data: {} });

    const create = (project: string, title: string) => fetch(`${origin}/api/v1/projects/${project}/cards`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    assert.equal((await create("nagare", "From HTTP")).status, 201);
    assert.deepEqual(await ownerEvents.next(), { event: "board", data: { project: "nagare" } });
    assert.deepEqual(await agentEvents.next(), { event: "board", data: { project: "nagare" } });

    assert.equal((await create("private", "Owner only")).status, 201);
    assert.deepEqual(await ownerEvents.next(), { event: "board", data: { project: "private" } });
    assert.equal((await create("nagare", "Rejected")).status, 409);

    const mcp = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${agentToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        method: "tools/call",
        jsonrpc: "2.0",
        id: 8,
        params: { name: "create_card", arguments: { project: "nagare", title: "From MCP" } },
      }),
    });
    assert.equal(mcp.status, 200);
    assert.deepEqual(await ownerEvents.next(), { event: "board", data: { project: "nagare" } });
    assert.deepEqual(await agentEvents.next(), { event: "board", data: { project: "nagare" } });

    const updated = await fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${agentToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        method: "tools/call",
        jsonrpc: "2.0",
        id: 9,
        params: {
          name: "update_card_details",
          arguments: {
            project: "nagare",
            cardId: "2",
            description: "A detailed ✨ context.",
            tags: [" pilot ", "MCP"],
            expectedVersion: 1,
          },
        },
      }),
    });
    assert.equal(updated.status, 200);
    const updatedBody = await readMcpJson(updated) as {
      result?: { structuredContent?: { description?: string; tags?: string[]; version?: number } };
    };
    assert.deepEqual(updatedBody.result?.structuredContent, {
      id: "2",
      title: "From MCP",
      lane: "General",
      description: "A detailed ✨ context.",
      tags: ["pilot", "MCP"],
      commentCount: 0,
      archivedAt: null,
      status: "new",
      rank: 1,
      version: 2,
      attention: null,
    });
    assert.deepEqual(await ownerEvents.next(), { event: "board", data: { project: "nagare" } });
    assert.deepEqual(await agentEvents.next(), { event: "board", data: { project: "nagare" } });

    const projectResponse = await fetch(`${origin}/api/v1/projects`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ slug: "new-project", name: "New project" }),
    });
    assert.equal(projectResponse.status, 201);
    assert.deepEqual(await ownerEvents.next(), { event: "projects", data: {} });
  } finally {
    await ownerEvents.close();
    await agentEvents.close();
  }
});

test("rejects an unauthorized event stream with the backend problem", async () => {
  let projectRequests = 0;
  const api = express();
  api.get("/api/v1/projects", (_request, response) => {
    projectRequests += 1;
    response.status(401).type("application/problem+json").json({ title: "Unauthorized", status: 401 });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));
  const head = await fetch(`${origin}/api/v1/events`, { method: "HEAD" });
  assert.equal(head.status, 405);
  assert.equal(head.headers.get("allow"), "GET");
  assert.equal(projectRequests, 0);
  const response = await fetch(`${origin}/api/v1/events`);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("www-authenticate"), "Bearer");
  assert.deepEqual(await response.json(), { title: "Unauthorized", status: 401 });
});

test("announces a new visible project when a concurrent board write authorizes first", async () => {
  const ownerToken = "owner-token-is-also-long-enough";
  const projects = new Map([["nagare", "Nagare"]]);
  let startedProjectWrite: (() => void) | undefined;
  let finishProjectWrite: (() => void) | undefined;
  const projectWriteStarted = new Promise<void>(resolve => { startedProjectWrite = resolve; });
  const projectWriteCanFinish = new Promise<void>(resolve => { finishProjectWrite = resolve; });
  const api = express();
  api.use(express.json());
  api.get("/api/v1/projects", (_request, response) => {
    response.json({ projects: [...projects].map(([slug, name]) => ({ slug, name })) });
  });
  api.post("/api/v1/projects", async (request, response) => {
    projects.set(request.body.slug, request.body.name);
    startedProjectWrite?.();
    await projectWriteCanFinish;
    response.status(201).json(request.body);
  });
  api.post("/api/v1/projects/:project/cards", (request, response) => {
    response.status(201).json({ id: "1", title: request.body.title, lane: "General", description: "", tags: [], commentCount: 0, archivedAt: null, status: "new", rank: 1, version: 1, attention: null });
  });

  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));
  const events = await openEvents(origin, ownerToken);
  try {
    assert.deepEqual(await events.next(), { event: "ready", data: {} });
    const projectWrite = fetch(`${origin}/api/v1/projects`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ slug: "new-project", name: "New project" }),
    });
    await projectWriteStarted;
    const cardWrite = await fetch(`${origin}/api/v1/projects/new-project/cards`, {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "First card" }),
    });
    assert.equal(cardWrite.status, 201);
    assert.deepEqual(await events.next(), { event: "projects", data: {} });
    assert.deepEqual(await events.next(), { event: "board", data: { project: "new-project" } });
    finishProjectWrite?.();
    assert.equal((await projectWrite).status, 201);
  } finally {
    finishProjectWrite?.();
    await events.close();
  }
});

test("closing the gateway aborts an event stream waiting for authorization", async () => {
  let authorizationStarted: (() => void) | undefined;
  const started = new Promise<void>(resolve => { authorizationStarted = resolve; });
  const api = express();
  api.get("/api/v1/projects", async (_request, response) => {
    authorizationStarted?.();
    await new Promise(() => {});
    response.json({ projects: [] });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const edge = createApp({ apiOrigin: await listen(api), webRoot });
  const origin = await listen(edge.app);
  const pending = fetch(`${origin}/api/v1/events`, { headers: { authorization: "Bearer owner" } });
  await started;
  await edge.close();
  await assert.rejects(pending);
});

test("publishes only committed, recognized mutations", async () => {
  const published: BoardInvalidation[] = [];
  const responses = [
    new Response(JSON.stringify({ title: "Conflict", status: 409 }), { status: 409, headers: { "content-type": "application/problem+json" } }),
    new Response(JSON.stringify({ id: "1" }), { status: 201, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ retried: true }), { status: 200, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ created: true }), { status: 201, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ retried: true }), { status: 200, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ created: true }), { status: 201, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ archived: true }), { status: 200, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ restored: true }), { status: 200, headers: { "content-type": "application/json" } }),
  ];
  const fetchImpl: typeof fetch = async () => responses.shift() ?? new Response(null, { status: 500 });
  const backend = new BackendClient("http://api.example", "Bearer owner", fetchImpl, event => published.push(event));

  await assert.rejects(backend.createCard("nagare", { title: "Rejected" }));
  await backend.createCard("nagare", { title: "Committed" });
  await backend.relay("/api/v1/projects/nagare/unknown", { method: "POST" });
  await backend.addComment("nagare", "1", { body: "Retry", requestId: "request-1" });
  await backend.addComment("nagare", "1", { body: "New", requestId: "request-2" });
  await backend.relay("/api/v1/projects/nagare/cards/1/comments", { method: "POST" });
  await backend.relay("/api/v1/projects/nagare/cards/1/comments", { method: "POST" });
  await backend.relay("/api/v1/projects/nagare/cards/1/archive", { method: "POST" });
  await backend.relay("/api/v1/projects/nagare/cards/1/restore", { method: "POST" });

  assert.deepEqual(published, [
    { type: "board", project: "nagare" },
    { type: "board", project: "nagare" },
    { type: "board", project: "nagare" },
    { type: "board", project: "nagare" },
    { type: "board", project: "nagare" },
  ]);

  const committed = new Response(JSON.stringify({ id: "2" }), { status: 201, headers: { "content-type": "application/json" } });
  const faultyObserver = new BackendClient("http://api.example", "Bearer owner", async () => committed, () => {
    throw new Error("observer failed");
  });
  assert.deepEqual(await faultyObserver.createCard("nagare", { title: "Still succeeds" }), { id: "2" });
});

test("publishes project reauthorization only after a successful agent token revoke", async () => {
  const published: BoardInvalidation[] = [];
  const responses = [
    new Response(JSON.stringify({ title: "Conflict" }), { status: 409, headers: { "content-type": "application/problem+json" } }),
    new Response(JSON.stringify({ id: "7", revokedAt: "2026-12-28T12:00:00Z" }), { status: 200, headers: { "content-type": "application/json" } }),
  ];
  const backend = new BackendClient(
    "http://api.example",
    "Bearer owner",
    async () => responses.shift() ?? new Response(null, { status: 500 }),
    event => published.push(event),
  );

  await backend.relay("/api/v1/projects/nagare/agent-tokens/7/revoke", { method: "POST" });
  await backend.relay("/api/v1/projects/nagare/agent-tokens/7/revoke", { method: "POST" });

  assert.deepEqual(published, [{ type: "projects" }]);
});

test("publishes only a newly committed Markdown import", async () => {
  const published: BoardInvalidation[] = [];
  const responses = [
    new Response(JSON.stringify({ preview: true }), { status: 200, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ retried: true }), { status: 200, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ imported: true }), { status: 201, headers: { "content-type": "application/json" } }),
    new Response(JSON.stringify({ title: "Conflict" }), { status: 409, headers: { "content-type": "application/problem+json" } }),
    new Response(JSON.stringify({ ignored: true }), { status: 201, headers: { "content-type": "application/json" } }),
  ];
  const backend = new BackendClient(
    "http://api.example",
    "Bearer owner",
    async () => responses.shift() ?? new Response(null, { status: 500 }),
    event => published.push(event),
  );

  await backend.relay("/api/v1/projects/my%20project/imports/markdown/preview", { method: "POST" });
  await backend.relay("/api/v1/projects/my%20project/imports/markdown", { method: "POST" });
  await backend.relay("/api/v1/projects/my%20project/imports/markdown", { method: "POST" });
  await backend.relay("/api/v1/projects/my%20project/imports/markdown", { method: "POST" });
  await backend.relay("/api/v1/projects/my%20project/imports/markdown/extra", { method: "POST" });

  assert.deepEqual(published, [{ type: "board", project: "my project" }]);
});

async function startEdge(webRoot: string, apiOrigin: string): Promise<{ origin: string }> {
  const edge = createApp({ apiOrigin, webRoot });
  return { origin: await listen(edge.app, edge.close) };
}

function allowAgentSessions(api: express.Express): void {
  api.get("/api/v1/session", (request, response) => {
    if (request.header("authorization") === `Bearer ${agentToken}`) {
      response.json({ actor: "agent", project: "nagare" });
      return;
    }
    response.status(401).json({ title: "Unauthorized", status: 401 });
  });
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

async function callTool(origin: string, name: string, args: Record<string, unknown>, id: number): Promise<unknown> {
  const response = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${agentToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ method: "tools/call", jsonrpc: "2.0", id, params: { name, arguments: args } }),
  });
  assert.equal(response.status, 200);
  const body = await readMcpJson(response) as { result?: { structuredContent?: unknown; isError?: boolean } };
  assert.notEqual(body.result?.isError, true);
  return body.result?.structuredContent;
}

async function openEvents(origin: string, token: string) {
  const abort = new AbortController();
  const response = await fetch(`${origin}/api/v1/events`, {
    headers: { authorization: `Bearer ${token}` },
    signal: abort.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
  assert.ok(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(): Promise<{ event: string; data: unknown }> {
      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (frame.startsWith(":")) continue;
          const event = frame.split("\n").find(line => line.startsWith("event: "))?.slice(7);
          const data = frame.split("\n").find(line => line.startsWith("data: "))?.slice(6);
          assert.ok(event && data);
          return { event, data: JSON.parse(data) as unknown };
        }
        const part = await reader.read();
        assert.equal(part.done, false, "event stream closed before the expected event");
        buffer += decoder.decode(part.value, { stream: true }).replaceAll("\r\n", "\n");
      }
    },
    async close(): Promise<void> {
      abort.abort();
      await reader.cancel().catch(() => undefined);
    },
  };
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
