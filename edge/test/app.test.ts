import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import { createApp, type EdgeConfig } from "../src/app.js";
import { BackendClient } from "../src/backend.js";
import type { AgentRunReport } from "../src/domain.js";
import type { BoardInvalidation } from "../src/events.js";

const agentToken = "test-agent-token-is-long-enough";
const emptyCardOrganization = { parent: null, children: [], prerequisites: [], dependents: [], checklist: [] };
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

test("upstream timeouts cover relay headers and body and allow the next request", async () => {
  const api = express();
  api.get("/api/v1/stall/:phase", (request, response) => {
    if (request.params.phase === "body") {
      response.set({ "Cache-Control": "public", Location: "/stale-location" });
      response.flushHeaders();
      response.write('{"incomplete":');
    }
    const cleanup = setTimeout(() => response.destroy(), 2_500);
    response.once("close", () => clearTimeout(cleanup));
  });
  api.get("/api/v1/projects", (_request, response) => response.json({ projects: [] }));
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api), { upstreamTimeoutMs: 120 });
  for (const phase of ["headers", "body"]) {
    const response = await fetch(`${origin}/api/v1/stall/${phase}`, { signal: AbortSignal.timeout(2_000) });
    assert.equal(response.status, 504);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("location"), null);
    assert.match(response.headers.get("content-type") ?? "", /^application\/problem\+json/);
    assert.deepEqual(await response.json(), {
      type: "about:blank",
      title: "Gateway Timeout",
      status: 504,
      detail: "The Nagare API did not respond in time",
    });
  }
  const recovered = await fetch(`${origin}/api/v1/projects`);
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { projects: [] });
});

test("disconnecting an ordinary HTTP or MCP request cancels its upstream fetch", { timeout: 7_000 }, async () => {
  const api = express();
  allowAgentSessions(api);
  let upstreamStarted = Promise.withResolvers<void>();
  let upstreamClosed = Promise.withResolvers<void>();
  api.get("/api/v1/projects", (_request, response) => {
    const closed = upstreamClosed;
    const cleanup = setTimeout(() => {
      closed.reject(new Error("The gateway did not cancel its upstream fetch"));
      response.destroy();
    }, 2_000);
    response.once("close", () => {
      clearTimeout(cleanup);
      closed.resolve();
    });
    upstreamStarted.resolve();
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api), { upstreamTimeoutMs: 4_000 });
  for (const transport of ["HTTP", "MCP"]) {
    upstreamStarted = Promise.withResolvers<void>();
    upstreamClosed = Promise.withResolvers<void>();
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(2_500)]);
    const completed = transport === "HTTP"
      ? fetch(`${origin}/api/v1/projects`, { signal })
      : mcpRequest(origin, agentToken, "tools/call", { name: "list_projects" }, signal);
    const aborted = assert.rejects(completed, { name: "AbortError" });
    await upstreamStarted.promise;
    controller.abort();
    await Promise.all([aborted, upstreamClosed.promise]);
  }
});

test("an MCP backend deadline also includes a stalled JSON body", async () => {
  const api = express();
  allowAgentSessions(api);
  let stall = true;
  api.get("/api/v1/projects", (_request, response) => {
    if (!stall) {
      response.json({ projects: [] });
      return;
    }
    response.type("application/json").flushHeaders();
    response.write('{"projects":');
    const cleanup = setTimeout(() => response.destroy(), 2_500);
    response.once("close", () => clearTimeout(cleanup));
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api), { upstreamTimeoutMs: 120 });
  const response = await mcpRequest(origin, agentToken, "tools/call", { name: "list_projects" });
  const message = (await readMcpJson(response)) as { result: { isError: boolean; content: { text: string }[] } };
  assert.equal(message.result.isError, true);
  assert.match(message.result.content[0]?.text ?? "", /did not respond in time/);
  stall = false;
  assert.deepEqual(await callTool(origin, "list_projects", {}, 12), { projects: [] });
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
    "list_archived_cards",
    "export_project",
    "get_project_overview",
    "search_cards",
    "get_card",
    "get_card_by_external_id",
    "list_activity",
    "list_lanes",
    "list_comments",
    "add_comment",
    "create_card",
    "update_card_details",
    "update_card_relationships",
    "update_card_checklist",
    "preview_markdown_import",
    "import_markdown",
    "import_structured_cards",
    "archive_card",
    "restore_card",
    "reorder_card",
    "merge_cards",
    "split_card",
    "reorder_lanes",
    "merge_lanes",
    "split_lane",
    "move_card",
    "start_card",
    "report_card_run",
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
        ...emptyCardOrganization,
      },
    });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));

  const listed = await callTool(origin, "list_comments", { project: "nagare", cardId: "9007199254740993", before: "42" }, 20);
  assert.deepEqual(listed, {
    comments: [{ id: "41", body: "Most recent", author: "owner", createdAt }],
    nextBefore: "41",
  });
  assert.equal(listAuthorization, `Bearer ${agentToken}`);
  assert.equal(listBefore, "42");

  const unicodeBody = ` ${"😀".repeat(4_000)} `;
  const added = await callTool(origin, "add_comment", {
    project: "nagare",
    cardId: "9007199254740993",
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

test("forwards discovery filters and keeps list_cards output compatible", async () => {
  const queries: Record<string, unknown>[] = [];
  const api = express();
  allowAgentSessions(api);
  api.get("/api/v1/projects/:project/board", (_request, response) => {
    response.json({ cards: [cardPayload("7")], lanes: ["General", "API"] });
  });
  api.get("/api/v1/projects/:project/overview", (_request, response) => {
    response.json({
      totalCards: 1,
      byStatus: [{ status: "ready", count: 1 }],
      lanes: [{ name: "General", count: 1 }],
      attentionCount: 0,
      blockedCount: 0,
      recentCount: 1,
      activityCursor: "91",
    });
  });
  api.get("/api/v1/projects/:project/activity", (request, response) => {
    queries.push({ ...request.query });
    response.json({
      events: [{
        id: "91",
        cardId: null,
        title: null,
        kind: "lanes_reordered",
        actor: "agent",
        detail: "Moved API before General",
        createdAt: "2026-12-28T12:00:00.000Z",
        archived: false,
      }],
      nextBefore: "80",
      latestEventId: "91",
    });
  });
  api.get("/api/v1/projects/:project/lanes", (_request, response) => {
    response.json({ lanes: ["General", "API"], revision: "12" });
  });
  api.get("/api/v1/projects/:project/cards", (request, response) => {
    queries.push({ ...request.query });
    response.json({
      cards: [{
        id: "7",
        title: "Search me",
        lane: "API & MCP",
        status: "ready",
        rank: 1,
        version: 3,
        needsAttention: false,
        blocked: false,
        commentCount: 2,
        updatedAt: "2026-12-28T12:00:00.000Z",
      }],
      nextBefore: null,
    });
  });
  api.get("/api/v1/projects/:project/cards/:id", (request, response) => response.json(cardPayload(request.params.id)));

  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));

  assert.deepEqual(await callTool(origin, "list_cards", { project: "nagare" }, 30), { cards: [cardPayload("7")] });
  assert.deepEqual(await callTool(origin, "get_project_overview", { project: "nagare" }, 31), {
    totalCards: 1,
    byStatus: [{ status: "ready", count: 1 }],
    lanes: [{ name: "General", count: 1 }],
    attentionCount: 0,
    blockedCount: 0,
    recentCount: 1,
    activityCursor: "91",
  });
  await callTool(origin, "search_cards", {
    project: "nagare",
    q: "API & MCP",
    status: "ready",
    lane: "API & MCP",
    tag: " gateway ",
    before: "70",
    limit: 17,
  }, 32);
  assert.deepEqual(await callTool(origin, "get_card", { project: "nagare", cardId: "7" }, 33), cardPayload("7"));
  const activity = await callTool(origin, "list_activity", {
    project: "nagare",
    after: "80",
    before: "100",
    limit: 9,
  }, 34) as { events?: { cardId?: unknown; title?: unknown }[] };
  assert.deepEqual(activity.events?.[0], {
    id: "91",
    cardId: null,
    title: null,
    kind: "lanes_reordered",
    actor: "agent",
    detail: "Moved API before General",
    createdAt: "2026-12-28T12:00:00.000Z",
    archived: false,
  });
  assert.deepEqual(await callTool(origin, "list_lanes", { project: "nagare" }, 35), {
    lanes: ["General", "API"],
    revision: "12",
  });
  assert.deepEqual(queries, [
    { q: "API & MCP", status: "ready", lane: "API & MCP", tag: "gateway", before: "70", limit: "17" },
    { after: "80", before: "100", limit: "9" },
  ]);
});

test("forwards archive, external lookup, export, and structured import through MCP", async () => {
  const requests: { path: string; body: unknown }[] = [];
  const api = express();
  api.use(express.json());
  allowAgentSessions(api);
  const extendedCard = { ...cardPayload("7"), externalId: "issue/7", checklist: [{ id: "1", text: "Parent", checked: false, depth: 0 }], prerequisites: [{ id: "8", title: "First", status: "ready", archived: false, blocking: false }] };
  api.get("/api/v1/projects/:project/archive", (_request, response) => response.json({ cards: [extendedCard] }));
  api.get("/api/v1/projects/:project/export", (_request, response) => response.json({ formatVersion: 1, project: { slug: "nagare" }, lanes: [], cards: [extendedCard], activity: [], extra: "kept" }));
  api.get("/api/v1/projects/:project/cards/by-external-id", (request, response) => {
    assert.equal(request.query.externalId, "issue/7");
    response.json(extendedCard);
  });
  api.post("/api/v1/projects/:project/imports/structured", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.status(201).json({ requestId: request.body.requestId, cardIds: ["11"] });
  });
  api.post("/api/v1/projects/:project/cards/:id/:operation", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.json(extendedCard);
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));

  assert.deepEqual(await callTool(origin, "list_archived_cards", { project: "nagare" }, 100), { cards: [extendedCard] });
  assert.deepEqual(await callTool(origin, "get_card_by_external_id", { project: "nagare", externalId: "issue/7" }, 101), extendedCard);
  assert.deepEqual(await callTool(origin, "export_project", { project: "nagare" }, 102), { formatVersion: 1, project: { slug: "nagare" }, lanes: [], cards: [extendedCard], activity: [], extra: "kept" });
  assert.deepEqual(await callTool(origin, "import_structured_cards", {
    project: "nagare", requestId: "structured-1", cards: [{ ref: "a", title: "Task", externalId: "issue/7", prerequisites: [{ ref: "b", blocking: false }], checklist: [{ text: "Parent", children: [{ text: "Child", checked: true }] }] }],
  }, 103), { requestId: "structured-1", cardIds: ["11"] });
  assert.deepEqual(await callTool(origin, "import_structured_cards", {
    project: "nagare", requestId: "structured-2", source: JSON.stringify({ formatVersion: 1, cards: [{ ref: "7", title: "Exported", externalId: null, parentRef: null, rank: 1, checklist: [{ id: "1", text: "Flat", checked: false }] }] }),
  }, 107), { requestId: "structured-2", cardIds: ["11"] });
  await callTool(origin, "archive_card", { project: "nagare", cardId: "7", expectedVersion: 3 }, 104);
  await callTool(origin, "restore_card", { project: "nagare", cardId: "7", expectedVersion: 4 }, 105);
  await callTool(origin, "update_card_relationships", { project: "nagare", cardId: "7", expectedVersion: 3, action: "add_prerequisite", relatedCardId: "8", blocking: false }, 106);
  assert.deepEqual(requests, [
    { path: "/api/v1/projects/nagare/imports/structured", body: { requestId: "structured-1", cards: [{ ref: "a", title: "Task", externalId: "issue/7", prerequisites: [{ ref: "b", blocking: false }], checklist: [{ text: "Parent", depth: 0 }, { text: "Child", checked: true, depth: 1 }] }] } },
    { path: "/api/v1/projects/nagare/imports/structured", body: { requestId: "structured-2", cards: [{ ref: "7", title: "Exported", externalId: null, parentRef: null, checklist: [{ text: "Flat", checked: false, depth: 0 }] }] } },
    { path: "/api/v1/projects/nagare/cards/7/archive", body: { expectedVersion: 3 } },
    { path: "/api/v1/projects/nagare/cards/7/restore", body: { expectedVersion: 4 } },
    { path: "/api/v1/projects/nagare/cards/7/relationships", body: { expectedVersion: 3, action: "add_prerequisite", relatedCardId: "8", blocking: false } },
  ]);
});

test("forwards card and lane workflow payloads through MCP", async () => {
  const requests: { path: string; body: unknown }[] = [];
  const api = express();
  api.use(express.json());
  allowAgentSessions(api);
  api.post("/api/v1/projects/:project/cards/:id/details", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.json({ ...cardPayload(request.params.id), title: request.body.title, lane: request.body.lane, version: 4 });
  });
  api.post("/api/v1/projects/:project/cards/:id/reorder", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.json({ ...cardPayload(request.params.id), version: 4 });
  });
  api.post("/api/v1/projects/:project/cards/:id/merge", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.json({ card: { ...cardPayload(request.params.id), version: 4 }, source: { ...cardPayload(request.body.sourceCardId), archivedAt: "2026-12-28T12:00:00.000Z" } });
  });
  api.post("/api/v1/projects/:project/cards/:id/split", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.status(201).json({ card: { ...cardPayload(request.params.id), version: 4 }, children: [cardPayload("20")] });
  });
  api.post("/api/v1/projects/:project/lanes/:operation", (request, response) => {
    requests.push({ path: request.path, body: request.body });
    response.json({ lanes: ["General", "API"], revision: "13" });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const { origin } = await startEdge(webRoot, await listen(api));

  await callTool(origin, "update_card_details", {
    project: "nagare", cardId: "7", expectedVersion: 3, title: "Renamed", lane: "API",
  }, 40);
  await callTool(origin, "reorder_card", {
    project: "nagare", cardId: "7", expectedVersion: 3, beforeCardId: "8",
  }, 41);
  await callTool(origin, "merge_cards", {
    project: "nagare", cardId: "7", expectedVersion: 3, sourceCardId: "9", sourceExpectedVersion: 2, tags: [" keep "],
  }, 42);
  await callTool(origin, "split_card", {
    project: "nagare", cardId: "7", expectedVersion: 3, remainingDescription: "Parent", cards: [{ title: "Child", tags: [" child "] }],
  }, 43);
  await callTool(origin, "reorder_lanes", {
    project: "nagare", lane: "API", beforeLane: "General", expectedRevision: "12",
  }, 44);
  await callTool(origin, "merge_lanes", {
    project: "nagare", source: "API", target: "General", expectedRevision: "12",
  }, 45);
  const cardIds = Array.from({ length: 40 }, (_, index) => String(index + 1));
  await callTool(origin, "split_lane", {
    project: "nagare", source: "General", lane: "API", cardIds, expectedRevision: "12",
  }, 46);
  const missingDetailField = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${agentToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      method: "tools/call",
      jsonrpc: "2.0",
      id: 47,
      params: { name: "update_card_details", arguments: { project: "nagare", cardId: "7", expectedVersion: 3 } },
    }),
  });
  const missingDetailBody = await readMcpJson(missingDetailField) as { result?: { isError?: boolean } };
  assert.equal(missingDetailBody.result?.isError, true);

  assert.deepEqual(requests, [
    { path: "/api/v1/projects/nagare/cards/7/details", body: { expectedVersion: 3, title: "Renamed", lane: "API" } },
    { path: "/api/v1/projects/nagare/cards/7/reorder", body: { expectedVersion: 3, beforeCardId: "8" } },
    { path: "/api/v1/projects/nagare/cards/7/merge", body: { expectedVersion: 3, sourceCardId: "9", sourceExpectedVersion: 2, tags: ["keep"] } },
    { path: "/api/v1/projects/nagare/cards/7/split", body: { expectedVersion: 3, remainingDescription: "Parent", cards: [{ title: "Child", tags: ["child"] }] } },
    { path: "/api/v1/projects/nagare/lanes/reorder", body: { lane: "API", expectedRevision: "12", beforeLane: "General" } },
    { path: "/api/v1/projects/nagare/lanes/merge", body: { source: "API", target: "General", expectedRevision: "12" } },
    { path: "/api/v1/projects/nagare/lanes/split", body: { source: "General", lane: "API", cardIds, expectedRevision: "12" } },
  ]);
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
      ...emptyCardOrganization,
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
      ...emptyCardOrganization,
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
      ...emptyCardOrganization,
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

test("event streams share per-credential capacity across board and MCP", async t => {
  const api = express();
  allowAgentSessions(api);
  const otherToken = "another-local-test-agent";
  let projectChecks = 0;
  let changeChecks = 0;
  api.get("/api/v1/projects", (request, response) => {
    projectChecks += 1;
    const token = request.header("authorization")?.replace(/^bearer +/i, "");
    if (token === agentToken || token === otherToken) {
      response.json({ projects: [{ slug: "nagare", name: "Nagare" }] });
      return;
    }
    response.status(401).json({ status: 401, title: "Unauthorized" });
  });
  api.get("/api/v1/projects/nagare/changes", (_request, response) => {
    changeChecks += 1;
    response.json({ cursor: "0", events: [], hasMore: false });
  });
  const webRoot = await mkdtemp(join(tmpdir(), "nagare-edge-"));
  const edge = createApp({ webRoot, apiOrigin: await listen(api), maxStreamsPerCredential: 2 });
  const origin = await listen(edge.app, edge.close);
  const params = { name: "board.changed", arguments: { project: "nagare" } };
  const streams: AbortController[] = [];

  async function openMcpStream() {
    const stream = new AbortController();
    streams.push(stream);
    const response = await mcpRequest(origin, agentToken, "events/stream", params,
      AbortSignal.any([stream.signal, AbortSignal.timeout(10_000)]));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/event-stream/);
    assert.ok(response.body);
    const reader = response.body.getReader();
    try {
      const decoder = new TextDecoder();
      let frame = "";
      while (!frame.includes("notifications/events/active")) {
        const part = await reader.read();
        assert.equal(part.done, false);
        frame += decoder.decode(part.value, { stream: true });
      }
    } finally { reader.releaseLock(); }
    return stream;
  }

  function boardStream(token: string, signal = AbortSignal.timeout(2_000)) {
    return fetch(`${origin}/api/v1/events`, {
      headers: { authorization: `bearer ${token}` },
      signal,
    });
  }

  async function assertLimited(response: Response) {
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "5");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      type: "about:blank",
      title: "Too Many Requests",
      status: 429,
      detail: "This credential already has too many open event streams",
    });
  }

  try {
    const first = await openMcpStream();
    let before = changeChecks;
    await delay(2_250);
    const one = changeChecks - before;
    const second = await openMcpStream();
    before = changeChecks;
    await delay(2_250);
    const two = changeChecks - before;
    t.diagnostic(`Idle project-log checks over 2.25 seconds: one stream ${one}, two streams ${two}`);
    assert.ok(one >= 1 && one <= 3, `one idle stream made ${one} checks`);
    assert.ok(two > one && two <= 6, `two idle streams made ${two} checks`);

    await assertLimited(await boardStream(agentToken));
    await assertLimited(await mcpRequest(origin, agentToken, "events/stream", params));
    await assertLimited(await mcpRequest(origin, agentToken, "subscriptions/listen", {}));
    assert.equal((await boardStream("invalid")).status, 401);
    assert.equal((await mcpRequest(origin, "invalid", "events/stream", params)).status, 401);
    const poll = await mcpRequest(origin, agentToken, "events/poll", params);
    assert.equal(poll.status, 200);
    assert.deepEqual((await readMcpJson(poll) as { result: { events: unknown[] } }).result.events, []);

    const other = new AbortController();
    streams.push(other);
    const checkedBefore = projectChecks;
    const separate = await boardStream(otherToken, other.signal);
    assert.equal(separate.status, 200);
    assert.equal(projectChecks - checkedBefore, 1);
    other.abort();

    first.abort();
    const reopened = new AbortController();
    streams.push(reopened);
    let board = await boardStream(agentToken, reopened.signal);
    for (let attempt = 0; board.status === 429 && attempt < 8; attempt++) {
      await board.body?.cancel();
      await delay(25);
      board = await boardStream(agentToken, reopened.signal);
    }
    assert.equal(board.status, 200);
    await assertLimited(await mcpRequest(origin, agentToken, "events/stream", params));

    second.abort();
    before = changeChecks;
    await delay(1_100);
    assert.equal(changeChecks, before);
    const reader = board.body!.getReader();
    await edge.close();
    await assert.rejects(reader.closed);
  } finally {
    for (const stream of streams) stream.abort();
    await edge.close();
  }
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
    response.status(201).json({ id: "1", title: request.body.title, lane: "General", description: "", tags: [], commentCount: 0, archivedAt: null, status: "new", rank: 1, version: 1, attention: null, ...emptyCardOrganization });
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

test("publishes only newly created structured imports", async () => {
  const published: BoardInvalidation[] = [];
  const responses = [201, 200, 409].map(status => new Response(JSON.stringify({ requestId: "batch-1", cardIds: ["1"] }), { status, headers: { "content-type": "application/json" } }));
  const backend = new BackendClient("http://api.example", "Bearer agent", async () => responses.shift()!, event => published.push(event));
  const input = { requestId: "batch-1", cards: [{ ref: "a", title: "Task" }] };
  await backend.importStructuredCards("nagare", input);
  await backend.importStructuredCards("nagare", input);
  await assert.rejects(backend.importStructuredCards("nagare", input));
  assert.deepEqual(published, [{ type: "board", project: "nagare" }]);
});

test("publishes agent report changes without invalidating the board on replay", async () => {
  const published: BoardInvalidation[] = [];
  const responses = [true, false, true, false].map(recorded => new Response(
    JSON.stringify({ recorded }),
    { headers: { "content-type": "application/json", ...(!recorded && { "x-nagare-run-replay": "1" }) } },
  ));
  const backend = new BackendClient("http://api.example", "Bearer agent", async () => responses.shift()!, event => published.push(event));
  const report: AgentRunReport = { runId: "test-run", sequence: 1, client: "codex", state: "active", estimateMinutes: null, usage: [] };
  assert.deepEqual(await backend.reportCardRun("nagare", "1", report), { recorded: true });
  assert.deepEqual(await backend.reportCardRun("nagare", "1", report), { recorded: false });
  const relay = () => backend.relay("/api/v1/projects/nagare/cards/1/runs", { method: "POST" });
  assert.deepEqual(await (await relay()).json(), { recorded: true });
  assert.deepEqual(await (await relay()).json(), { recorded: false });
  assert.deepEqual(published, [{ type: "board", project: "nagare" }, { type: "board", project: "nagare" }]);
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

test("publishes committed card restructure and lane mutations from HTTP and MCP clients", async () => {
  const published: BoardInvalidation[] = [];
  const responses = Array.from({ length: 7 }, () => new Response(
    JSON.stringify({ lanes: ["General"], revision: "2" }),
    { status: 200, headers: { "content-type": "application/json" } },
  ));
  const backend = new BackendClient(
    "http://api.example",
    "Bearer agent",
    async () => responses.shift() ?? new Response(null, { status: 500 }),
    event => published.push(event),
  );

  await backend.reorderCard("nagare", "1", { expectedVersion: 1 });
  await backend.mergeCards("nagare", "1", { expectedVersion: 1, sourceCardId: "2", sourceExpectedVersion: 1 });
  await backend.splitCard("nagare", "1", { expectedVersion: 1, cards: [{ title: "Child" }] });
  await backend.reorderLanes("nagare", { lane: "General", expectedRevision: "1" });
  await backend.mergeLanes("nagare", { source: "API", target: "General", expectedRevision: "1" });
  await backend.splitLane("nagare", { source: "General", lane: "API", cardIds: ["1"], expectedRevision: "1" });
  await backend.relay("/api/v1/projects/nagare/lanes/reorder", { method: "POST" });

  assert.deepEqual(published, Array.from({ length: 7 }, () => ({ type: "board", project: "nagare" })));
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

async function startEdge(webRoot: string, apiOrigin: string, options: Partial<Pick<EdgeConfig,
  "upstreamTimeoutMs" | "maxStreamsPerCredential">> = {}): Promise<{ origin: string }> {
  const edge = createApp({ apiOrigin, webRoot, ...options });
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

function mcpRequest(origin: string, token: string, method: string, params: Record<string, unknown>, signal = AbortSignal.timeout(10_000)) {
  const protocol = "2026-07-28";
  return fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "mcp-protocol-version": protocol,
      "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
      "io.modelcontextprotocol/protocolVersion": protocol,
      "io.modelcontextprotocol/clientInfo": { name: "nagare-events-test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
    } } }),
    signal,
  });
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

function cardPayload(id: string) {
  return {
    id,
    title: "Search me",
    lane: "General",
    description: "Details",
    tags: ["gateway"],
    commentCount: 2,
    archivedAt: null,
    status: "ready",
    rank: 1,
    version: 3,
    statusSince: "2026-12-27T12:00:00.000Z",
    updatedAt: "2026-12-28T12:00:00.000Z",
    attention: null,
    ...emptyCardOrganization,
  };
}
