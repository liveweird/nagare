import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { createConnection, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApp } from "../src/app.js";
import { BROWSER_SESSION_PATH, BrowserSessions, listenForBrowserTickets } from "../src/browser-sessions.js";

const ownerToken = "test-owner-token-for-local-sessions";
const workspaceProof = "a".repeat(64);
const otherProof = "b".repeat(64);
const projectsPath = "/api/v1/projects";
const eventsPath = "/api/v1/events";

test("accepts a socket-issued ticket once and limits cookie access to its browser origin and proof", async t => {
  const { origin, socketPath, request, exchange, forwarded } = await startGateway(t);
  const ticket = await readTicket(socketPath);
  assert.equal((await stat(socketPath)).mode & 0o777, 0o600);
  assert.equal((await exchange("f".repeat(64))).status, 401);
  assert.equal((await exchange(ticket, { origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await exchange(ticket, { "sec-fetch-site": "same-site" })).status, 403);
  assert.equal(await statusForAltHost(origin), 403);
  assert.equal((await request(BROWSER_SESSION_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ticket }),
  })).status, 403);

  const malformed = await request(BROWSER_SESSION_PATH, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: '{"ticket":invalid}',
  });
  assert.equal(malformed.status, 400);
  assert.equal(await malformed.text(), "Bad Request");

  const created = await exchange(ticket);
  const cookie = sessionCookie(created);
  const setCookie = created.headers.get("set-cookie");
  assert.match(setCookie ?? "", /; HttpOnly\b/);
  assert.doesNotMatch(setCookie ?? "", /; Secure\b/);
  assert.match(setCookie ?? "", /; SameSite=Strict\b/);
  assert.match(setCookie ?? "", /; Path=\/api\/v1\b/);
  assert.doesNotMatch(setCookie ?? "", /; Domain=/i);
  assert.equal(created.headers.get("cache-control"), "no-store");
  assert.equal(await created.text(), "");
  assert.equal((await exchange(ticket)).status, 401);

  assert.equal((await request(BROWSER_SESSION_PATH, { headers: { cookie } })).status, 204);
  assert.equal((await request(projectsPath, { headers: { "x-nagare-browser": otherProof, cookie } })).status, 401);
  assert.equal((await request(projectsPath, { headers: { "sec-fetch-site": "same-site", cookie } })).status, 403);
  assert.equal((await fetch(`${origin}${projectsPath}`, { headers: { cookie } })).status, 401);
  assert.equal((await request("/mcp", { headers: { cookie } })).status, 401);
  assert.deepEqual(forwarded, [null]);

  const projects = await request(projectsPath, { headers: { cookie } });
  assert.equal(projects.status, 200);
  assert.equal(projects.headers.get("cache-control"), "no-store");
  assert.deepEqual(await projects.json(), { projects: [{ slug: "private", name: "Private" }] });
  assert.deepEqual(forwarded, [null, `Bearer ${ownerToken}`]);

  assert.equal((await request(projectsPath, { headers: { authorization: "Bearer invalid", cookie } })).status, 401);
  assert.equal(forwarded.at(-1), "Bearer invalid");

  const unavailable = await request("/api/v1/unavailable", { headers: { cookie } });
  assert.equal(unavailable.status, 502);
  assert.doesNotMatch(await unavailable.text(), /test-owner-token-for-local-sessions/);
});

test("expires tickets and sessions, and closes browser streams on logout", async t => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { origin, socketPath, request, exchange } = await startGateway(t);
  const expiredTicket = await readTicket(socketPath);
  t.mock.timers.tick(60_001);
  assert.equal((await exchange(expiredTicket)).status, 401);

  const cookie = sessionCookie(await exchange(await readTicket(socketPath)));
  const stream = await request(eventsPath, { headers: { cookie } });
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get("cache-control") ?? "", /no-store/);
  const reader = stream.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: ready/);

  const logout = await request(BROWSER_SESSION_PATH, { method: "DELETE", headers: { cookie, origin } });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("set-cookie") ?? "", /^nagare_browser_\d+=;/);
  assert.equal(await reader.read().then(part => part.done, () => true), true);
  assert.equal((await request(projectsPath, { headers: { cookie } })).status, 401);

  const nextCookie = sessionCookie(await exchange(await readTicket(socketPath)));
  const replacement = sessionCookie(await exchange(await readTicket(socketPath), { cookie: nextCookie }));
  assert.equal((await request(projectsPath, { headers: { cookie: nextCookie } })).status, 401);
  t.mock.timers.tick(8 * 60 * 60 * 1_000 + 1);
  assert.equal((await request(projectsPath, { headers: { cookie: replacement } })).status, 401);
});

test("a browser proof session shares stream capacity with its direct owner credential", async t => {
  const { origin, socketPath, request, exchange } = await startGateway(t, 1);
  const cookie = sessionCookie(await exchange(await readTicket(socketPath)));
  const stream = await request(eventsPath, { headers: { cookie } });
  assert.equal(stream.status, 200);
  try {
    const bearer = await fetch(`${origin}${eventsPath}`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal(bearer.status, 429);
    await bearer.body?.cancel();
  } finally { await stream.body?.cancel(); }
});

async function startGateway(t: TestContext, maxStreamsPerCredential?: number) {
  const dir = await mkdtemp(join(tmpdir(), "nagare-session-"));
  const socketPath = join(dir, "ticket.sock");
  const listener = createServer();
  const started = once(listener, "listening");
  listener.listen(0, "127.0.0.1");
  await started;
  const { port } = listener.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  const sessions = new BrowserSessions(port, ownerToken);
  const tickets = await listenForBrowserTickets(socketPath, sessions);

  const forwarded: Array<string | null> = [];
  const edge = createApp({
    apiOrigin: "http://api.example",
    webRoot: dir,
    browserSessions: sessions,
    ...(maxStreamsPerCredential === undefined ? {} : { maxStreamsPerCredential }),
    fetchImpl: async (input, init) => {
      const request = new Request(input, init);
      const authorization = request.headers.get("authorization");
      forwarded.push(authorization);
      assert.equal(request.headers.has("cookie"), false);
      assert.equal(request.headers.has("x-nagare-browser"), false);
      if (authorization !== `Bearer ${ownerToken}`) {
        return Response.json({ title: "Unauthorized", status: 401 }, { status: 401 });
      }
      if (new URL(request.url).pathname === "/api/v1/unavailable") throw new Error(`Upstream failure: ${authorization}`);
      return Response.json({ projects: [{ slug: "private", name: "Private" }] }, {
        headers: { "Cache-Control": "public, max-age=60" },
      });
    },
  });
  listener.on("request", edge.app);
  t.after(async () => {
    await edge.close();
    const closed = Promise.all([once(listener, "close"), once(tickets, "close")]);
    listener.close();
    listener.closeAllConnections();
    tickets.close();
    await closed;
    await rm(dir, { recursive: true });
  });

  function request(path: string, init?: RequestInit): Promise<Response> {
    const headers = new Headers(init?.headers);
    if (!headers.has("sec-fetch-site")) headers.set("sec-fetch-site", "same-origin");
    if (!headers.has("x-nagare-browser")) headers.set("x-nagare-browser", workspaceProof);
    return fetch(`${origin}${path}`, { ...init, headers });
  }

  function exchange(ticket: string, headers?: Record<string, string>): Promise<Response> {
    return request(BROWSER_SESSION_PATH, {
      method: "POST",
      body: JSON.stringify({ ticket }),
      headers: { origin, "content-type": "application/json", ...headers },
    });
  }

  return { origin, socketPath, request, exchange, forwarded };
}

async function statusForAltHost(origin: string): Promise<number | undefined> {
  const endpoint = new URL(BROWSER_SESSION_PATH, origin);
  return new Promise((resolve, reject) => {
    const request = httpRequest(endpoint, {
      headers: {
        host: `localhost:${endpoint.port}`,
        "sec-fetch-site": "same-origin",
        "x-nagare-browser": workspaceProof,
      },
    }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("error", reject);
    request.end();
  });
}

async function readTicket(path: string): Promise<string> {
  const connection = createConnection(path);
  connection.setEncoding("utf8");
  let value = "";
  for await (const chunk of connection) value += chunk;
  assert.match(value, /^[a-f0-9]{64}\n$/);
  return value.trimEnd();
}

function sessionCookie(response: Response): string {
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);
  assert.match(cookie, /^nagare_browser_\d+=[a-f0-9]{64}$/);
  return cookie;
}
