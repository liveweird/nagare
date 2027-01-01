import assert from "node:assert/strict";
import test from "node:test";
import SwaggerParser from "@apidevtools/swagger-parser";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { connectMcp, eventRequest } from "./mcp-client.mjs";
import { checkWebContract } from "./web-contract.mjs";

const origin = "http://127.0.0.1:8080";
const owner = process.env.NAGARE_OWNER_TOKEN;
const agent = process.env.NAGARE_AGENT_TOKEN;
const project = process.env.NAGARE_AGENT_PROJECT;
const projectPath = "/api/v1/projects/{project}";
const cardPath = projectPath + "/cards/{id}";
const commentsPath = cardPath + "/comments";
const runsPath = cardPath + "/runs";
const markdownImportPath = projectPath + "/imports/markdown";
const agentTokensPath = projectPath + "/agent-tokens";
const revokeTokenPath = agentTokensPath + "/{id}/revoke";
const browserSessionPath = "/api/v1/browser-session";

const contract = await SwaggerParser.validate("/app/openapi/nagare.yaml");
const validator = new Ajv2020({ allErrors: true });
addFormats(validator);
validator.addFormat("int64", {
    type: "string",
    validate(value) {
        if (!/^-?(?:0|[1-9][0-9]{0,18})$/.test(value)) return false;
        const number = BigInt(value);
        return number >= -9_223_372_036_854_775_808n && number <= 9_223_372_036_854_775_807n;
    },
});

test("browser card ID and session wire types match OpenAPI", async () => {
    await checkWebContract(contract);
});

async function call(method, route, { token, status = 200, params = {}, query = {}, body } = {}) {
    const path = route.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(params[key]));
    const url = new URL(path, origin);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const headers = token ? { Authorization: "Bearer " + token } : {};
    const operation = contract.paths[route][method.toLowerCase()];

    if (body !== undefined) {
        const input = operation.requestBody.content["application/json"].schema;
        assert.ok(validator.validate(input, body), validator.errorsText());
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
    });
    if (route === agentTokensPath && method === "POST" && status === 201) {
        assert.equal(response.headers.get("cache-control"), "no-store");
    }
    return validateResponse(response, operation, status, method + " " + path, route.startsWith(agentTokensPath));
}

async function validateResponse(response, operation, status, request, redactBody = false) {
    const text = await response.text();
    const details = redactBody ? "" : " returned " + text;
    assert.equal(response.status, status, request + details);
    const described = operation.responses[status] ?? operation.responses.default;
    assert.ok(described, `${request} has no declared response for ${status}`);
    if (described.content === undefined) {
        assert.equal(text, "", request + " must return an empty body");
        return;
    }
    const mediaType = response.headers.get("content-type")?.split(";")[0];
    const schema = described.content[mediaType]?.schema;
    assert.ok(schema, `${request} has no declared ${mediaType} content for ${status}`);
    const data = mediaType === "application/json" || mediaType.endsWith("+json") ? JSON.parse(text) : text;
    assert.ok(validator.validate(schema, data), validator.errorsText() + details);
    return data;
}

async function openEvents(t, token) {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const response = await fetch(origin + "/api/v1/events", {
        headers: { Authorization: "Bearer " + token, Accept: "text/event-stream" },
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return async function nextEvent() {
        for (;;) {
            const boundary = buffer.indexOf("\n\n");
            if (boundary < 0) {
                const { done, value } = await reader.read();
                assert.equal(done, false, "SSE disconnected before the expected event");
                buffer = (buffer + value).replaceAll("\r\n", "\n");
                continue;
            }
            const lines = buffer.slice(0, boundary).split("\n");
            buffer = buffer.slice(boundary + 2);
            const type = lines.find((line) => line.startsWith("event:"))?.slice(6).trim();
            if (!type) continue;
            const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
            return { type, data: JSON.parse(data) };
        }
    };
}

test("project scope, rank, simultaneous claims, and owner handoff", async () => {
    await call("GET", "/healthz");
    await call("GET", "/api/v1/projects", { status: 401 });
    const { projects } = await call("GET", "/api/v1/projects", { token: agent });
    assert.deepEqual(projects.map((entry) => entry.slug), [project]);

    const other = { slug: "different-project", name: "Different project" };
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: other });
    const outside = await fetch(origin + "/api/v1/projects/" + other.slug + "/board", {
        headers: { Authorization: "Bearer " + agent },
    });
    assert.ok([403, 404].includes(outside.status), "agent cannot read another project's cards");

    const params = { project };
    const created = await call("POST", projectPath + "/cards", {
        token: agent, status: 201, params, body: { title: "Verify the release handoff", lane: "Infrastructure" },
    });
    const second = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params, body: { title: "Summarize the changes" },
    });
    assert.equal(created.status, "new");
    assert.equal(created.attention, null);
    assert.equal(created.description, "");
    assert.deepEqual(created.tags, []);
    assert.equal(created.archivedAt, null);

    const reordered = await call("POST", cardPath + "/move", {
        token: owner,
        params: { project, id: second.id },
        body: { status: "new", expectedVersion: second.version, beforeCardId: created.id },
    });
    const ordered = await call("GET", projectPath + "/board", { token: owner, params });
    assert.deepEqual(ordered.cards.map((card) => card.id), [reordered.id, created.id]);
    assert.ok(ordered.cards[0].rank < ordered.cards[1].rank);

    const cardParams = { project, id: created.id };
    const orderedCard = ordered.cards.find((card) => card.id === created.id);
    const ready = await call("POST", cardPath + "/move", {
        token: owner, params: cardParams, body: { status: "ready", expectedVersion: orderedCard.version },
    });

    const moveUrl = origin + "/api/v1/projects/" + project + "/cards/" + ready.id + "/move";
    const attempt = () => fetch(moveUrl, {
        method: "POST",
        headers: { Authorization: "Bearer " + agent, "Content-Type": "application/json" },
        body: JSON.stringify({ status: "in_progress", expectedVersion: ready.version }),
        signal: AbortSignal.timeout(10_000),
    });
    const claims = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(claims.map((response) => response.status).sort(), [200, 409]);
    const running = await claims.find((response) => response.ok).json();
    await claims.find((response) => !response.ok).arrayBuffer();

    const attentionPath = cardPath + "/attention";
    const request = { question: "Include the migration in this release?", blocking: true, expectedVersion: running.version };
    const ownerDenied = await call("POST", attentionPath, {
        token: owner, status: 403, params: cardParams, body: request,
    });
    assert.match(ownerDenied.detail, /Only agents can request attention/);
    await call("POST", attentionPath, {
        token: agent, status: 403, params: { ...cardParams, project: other.slug }, body: request,
    });
    const afterDenial = await call("GET", cardPath, { token: owner, params: cardParams });
    assert.equal(afterDenial.attention, null);
    assert.equal(afterDenial.version, running.version);
    const staleRequest = await call("POST", attentionPath, {
        token: agent, status: 409, params: cardParams, body: { ...request, expectedVersion: running.version - 1 },
    });
    assert.equal(staleRequest.type, "urn:nagare:problem:stale-card");

    const questioned = await call("POST", attentionPath, {
        token: agent, params: cardParams, body: request,
    });
    assert.equal(questioned.status, "in_progress");
    assert.deepEqual(questioned.attention, { question: request.question, blocking: true, requestedBy: "agent" });
    assert.equal(questioned.version, running.version + 1);
    assert.equal(questioned.rank, running.rank);
    assert.equal(questioned.statusSince, running.statusSince);

    const answer = { answer: "Include the migration.", expectedVersion: questioned.version };
    await call("POST", cardPath + "/attention/resolve", {
        token: agent, status: 403, params: cardParams, body: answer,
    });
    const resolved = await call("POST", cardPath + "/attention/resolve", {
        token: owner, params: cardParams, body: answer,
    });
    assert.equal(resolved.attention, null);
    assert.equal(resolved.status, "in_progress");
    assert.equal(resolved.lastAnswer, answer.answer);

    const details = { description: "Review the migration checklist.\nKeep this answer with the card.", tags: ["database", "release"] };
    await call("POST", cardPath + "/details", {
        token: agent, status: 403, params: { project: other.slug, id: created.id },
        body: { ...details, expectedVersion: resolved.version },
    });
    await call("POST", cardPath + "/details", {
        token: owner, status: 400, params: cardParams,
        body: { ...details, tags: ["database", " database "], expectedVersion: resolved.version },
    });
    const edit = (token) => fetch(origin + "/api/v1/projects/" + project + "/cards/" + resolved.id + "/details", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ ...details, expectedVersion: resolved.version }),
        signal: AbortSignal.timeout(10_000),
    });
    const edits = await Promise.all([edit(owner), edit(agent)]);
    assert.deepEqual(edits.map((response) => response.status).sort(), [200, 409]);
    const updated = await edits.find((response) => response.ok).json();
    const conflict = await edits.find((response) => !response.ok).json();
    assert.ok(validator.validate(contract.components.schemas.Card, updated), validator.errorsText());
    assert.equal(conflict.type, "urn:nagare:problem:stale-card");
    assert.deepEqual({ description: updated.description, tags: updated.tags }, details);
    assert.equal(updated.version, resolved.version + 1);
    for (const field of ["status", "statusSince", "rank", "attention", "lastAnswer"]) {
        assert.deepEqual(updated[field], resolved[field], field);
    }
});

test("board events cover successful HTTP writes within the caller's scope", async (t) => {
    await call("GET", "/api/v1/events", { status: 401 });
    const ownerEvent = await openEvents(t, owner);
    const agentEvent = await openEvents(t, agent);
    assert.deepEqual(await ownerEvent(), { type: "ready", data: {} });
    assert.deepEqual(await agentEvent(), { type: "ready", data: {} });

    const privateProject = { slug: "owner-events-check", name: "Owner events check" };
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: privateProject });
    assert.deepEqual(await ownerEvent(), { type: "projects", data: {} });

    const privateCard = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project: privateProject.slug }, body: { title: "Owner-only board change" },
    });
    assert.deepEqual(await ownerEvent(), { type: "board", data: { project: privateProject.slug } });

    await call("POST", cardPath + "/move", {
        token: owner, status: 409, params: { project: privateProject.slug, id: privateCard.id },
        body: { status: "ready", expectedVersion: privateCard.version + 1 },
    });
    await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project }, body: { title: "Shared board change" },
    });
    const shared = { type: "board", data: { project } };
    assert.deepEqual(await ownerEvent(), shared, "the rejected write must not send a board event");
    assert.deepEqual(await agentEvent(), shared, "the scoped agent must not receive private project events");
});

test("the owner can focus a card independently of blocking attention and workflow position", async (t) => {
    const card = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project }, body: { title: "Focus persists after recreation" },
    });
    assert.equal(card.focused, false);
    const params = { project, id: card.id };
    const write = (route, token, body, status = 200) => call("POST", cardPath + route, { token, params, body, status });
    const focus = (previous, focused, token = owner, status = 200) =>
        write("/details", token, { expectedVersion: previous.version, focused }, status);
    const working = await write("/move", owner, { status: "in_progress", expectedVersion: card.version });
    await focus(working, true, agent, 403);
    const asked = await write("/attention", agent, {
        question: "Can the owner confirm the next step?", blocking: true, expectedVersion: working.version,
    });
    assert.equal(asked.focused, false);
    const boardEvent = await openEvents(t, agent);
    assert.deepEqual(await boardEvent(), { type: "ready", data: {} });

    const marked = await focus(asked, true);
    assert.deepEqual(await boardEvent(), { type: "board", data: { project } });
    assert.equal(marked.focused, true);
    assert.equal(marked.version, asked.version + 1);
    for (const field of ["status", "rank", "statusSince", "attention"]) assert.deepEqual(marked[field], asked[field]);
    await focus(asked, false, owner, 409);
    await write("/details", agent, { expectedVersion: marked.version, title: "An unauthorized edit", focused: false }, 403);
    const rpc = await connectMcp(origin, agent);
    const loaded = await rpc({
        id: 2, method: "tools/call", params: { name: "get_card", arguments: { project, cardId: card.id } },
    });
    assert.deepEqual(loaded.structuredContent, marked);
    const edited = await write("/details", agent, { expectedVersion: marked.version, description: "An ordinary scoped edit." });
    assert.equal(edited.focused, true);

    const unmarked = await focus(edited, false);
    assert.equal(unmarked.focused, false);
    assert.deepEqual(unmarked.attention, asked.attention);
    const focusedAgain = await focus(unmarked, true);
    const answered = await write("/attention/resolve", owner, {
        answer: "Continue the work.", expectedVersion: focusedAgain.version,
    });
    assert.equal(answered.focused, true);
    assert.equal(answered.attention, null);
    const archived = await write("/archive", owner, { expectedVersion: answered.version });
    assert.equal(archived.focused, true);
    await focus(archived, false, owner, 404);
    const restored = await write("/restore", owner, { expectedVersion: archived.version });
    assert.equal(restored.focused, true);
    assert.equal(restored.archivedAt, null);
});

test("ordinary comments paginate and retry without changing the Ready claim version", async () => {
    const card = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project }, body: { title: "Follow the release discussion" },
    });
    const params = { project, id: card.id };
    const ready = await call("POST", cardPath + "/move", {
        token: owner, params, body: { status: "ready", expectedVersion: card.version },
    });
    assert.equal(ready.commentCount, 0);
    assert.deepEqual(await call("GET", commentsPath, { token: agent, params }), { comments: [], nextBefore: null });

    const sharedRequestId = "discussion-opening";
    const [ownerPost, agentPost] = await Promise.all([
        call("POST", commentsPath, { token: owner, status: 201, params, body: { body: "Check the release notes.", requestId: sharedRequestId } }),
        call("POST", commentsPath, { token: agent, status: 201, params, body: { body: "The notes are ready.\nSee the migration section.", requestId: sharedRequestId } }),
    ]);
    assert.equal(ownerPost.comment.author, "owner");
    assert.equal(agentPost.comment.author, "agent");
    assert.notEqual(ownerPost.comment.id, agentPost.comment.id);
    for (const result of [ownerPost, agentPost]) {
        for (const field of ["version", "status", "statusSince", "rank", "attention", "lastAnswer"]) {
            assert.deepEqual(result.card[field], ready[field], field);
        }
    }

    const retry = await call("POST", commentsPath, {
        token: owner, params, body: { body: "  Check the release notes.  ", requestId: sharedRequestId },
    });
    assert.deepEqual(retry.comment, ownerPost.comment);
    assert.equal(retry.card.commentCount, 2);
    await call("POST", commentsPath, {
        token: owner, status: 409, params, body: { body: "Different content", requestId: sharedRequestId },
    });
    await call("GET", commentsPath, { token: agent, status: 403, params: { ...params, project: "different-project" } });
    await call("POST", commentsPath, {
        token: agent, status: 403, params: { ...params, project: "different-project" }, body: { body: "Outside project", requestId: "outside" },
    });
    await call("GET", commentsPath, { token: owner, status: 400, params, query: { before: "0" } });

    const claimed = await call("POST", cardPath + "/move", {
        token: agent, params, body: { status: "in_progress", expectedVersion: ready.version },
    });
    assert.equal(claimed.commentCount, 2);
    assert.equal(claimed.version, ready.version + 1);

    for (let index = 0; index < 49; index += 1) {
        await call("POST", commentsPath, {
            token: owner, status: 201, params, body: { body: `Release follow-up ${index + 1}`, requestId: `follow-up-${index + 1}` },
        });
    }
    const latest = await call("GET", commentsPath, { token: agent, params });
    assert.equal(latest.comments.length, 50);
    assert.equal(latest.comments[0].body, "Release follow-up 49");
    assert.equal(latest.nextBefore, latest.comments.at(-1).id);
    const older = await call("GET", commentsPath, { token: agent, params, query: { before: latest.nextBefore } });
    assert.equal(older.comments.length, 1);
    assert.equal(older.nextBefore, null);
    const ordered = [...latest.comments, ...older.comments].map((comment) => BigInt(comment.id));
    assert.ok(ordered.every((id, index) => index === 0 || id < ordered[index - 1]));
    const board = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    assert.equal(board.cards.find((item) => item.id === card.id).commentCount, 51);
});

test("the owner archives and restores a completed card with its history and saved rank", async (t) => {
    const archivedTitle = "Archive persists after recreation";
    const card = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project },
        body: { title: archivedTitle, description: "Keep the completed work readable.", tags: ["historical"] },
    });
    const params = { project, id: card.id };
    const archivePath = cardPath + "/archive";
    const restorePath = cardPath + "/restore";
    const done = await call("POST", cardPath + "/move", {
        token: owner, params, body: { status: "done", expectedVersion: card.version },
    });
    const commented = await call("POST", commentsPath, {
        token: agent, status: 201, params,
        body: { body: "Preserve this discussion in the archive.", requestId: "archival-history" },
    });
    const questioned = await call("POST", cardPath + "/attention", {
        token: agent, params, body: { question: "Can this be archived?", blocking: true, expectedVersion: done.version },
    });
    await call("POST", archivePath, { token: owner, status: 409, params, body: { expectedVersion: questioned.version } });
    const readyToArchive = await call("POST", cardPath + "/attention/resolve", {
        token: owner, params, body: { answer: "Yes, the work is complete.", expectedVersion: questioned.version },
    });
    const ownerEvent = await openEvents(t, owner);
    assert.deepEqual(await ownerEvent(), { type: "ready", data: {} });
    await call("POST", archivePath, { token: owner, status: 409, params, body: { expectedVersion: readyToArchive.version - 1 } });
    const archived = await call("POST", archivePath, { token: owner, params, body: { expectedVersion: readyToArchive.version } });
    assert.deepEqual(await ownerEvent(), { type: "board", data: { project } });
    assert.ok(archived.archivedAt);
    assert.equal(archived.version, readyToArchive.version + 1);
    for (const field of ["status", "statusSince", "rank", "description", "tags", "commentCount", "attention", "lastAnswer"]) {
        assert.deepEqual(archived[field], readyToArchive[field], field);
    }

    const active = await call("GET", projectPath + "/board", { token: agent, params: { project } });
    assert.ok(!active.cards.some((item) => item.id === card.id));
    const archive = await call("GET", projectPath + "/archive", { token: owner, params: { project } });
    assert.ok(archive.cards.some((item) => item.id === card.id));
    const history = await call("GET", commentsPath, { token: owner, params });
    assert.deepEqual(history.comments, [commented.comment]);
    const repeated = await call("POST", commentsPath, {
        token: agent, params, body: { body: commented.comment.body, requestId: "archival-history" },
    });
    assert.equal(repeated.comment.id, commented.comment.id);
    assert.ok(repeated.card.archivedAt);
    await call("POST", commentsPath, {
        token: owner, status: 409, params, body: { body: "Cannot append to archived work", requestId: "after-archive" },
    });
    await call("POST", cardPath + "/details", {
        token: owner, status: 404, params, body: { description: "Read-only work", tags: [], expectedVersion: archived.version },
    });

    const next = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project }, body: { title: "Complete a different card while the original is archived" },
    });
    const nextDone = await call("POST", cardPath + "/move", {
        token: owner, params: { project, id: next.id }, body: { status: "done", expectedVersion: next.version },
    });
    assert.equal(nextDone.rank, archived.rank);
    const restored = await call("POST", restorePath, { token: owner, params, body: { expectedVersion: archived.version } });
    assert.equal(restored.archivedAt, null);
    assert.equal(restored.version, archived.version + 1);
    assert.equal(restored.statusSince, archived.statusSince);
    assert.equal(restored.rank, archived.rank);
    const afterRestore = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const shifted = afterRestore.cards.find((item) => item.id === next.id);
    assert.equal(shifted.rank, nextDone.rank + 1);
    assert.equal(shifted.version, nextDone.version);
    await call("POST", archivePath, { token: owner, params, body: { expectedVersion: restored.version } });
});

test("the owner previews and atomically confirms an unchanged Markdown backlog", async (t) => {
    const slug = "markdown-pilot-check";
    const params = { project: slug };
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug, name: "Markdown pilot check" } });

    const releaseNotes = { title: "Write the deployment notes", lane: "Delivery" };
    const releaseGuide = { title: "Validate the release guide 📎", lane: "Adoption" };
    const moveNotes = { title: "Move existing backlog notes", lane: "Adoption" };
    const add = (body) => call("POST", projectPath + "/cards", { token: owner, status: 201, params, body });
    const board = () => call("GET", projectPath + "/board", { token: owner, params });
    async function archive(card) {
        const cardParams = { ...params, id: card.id };
        const done = await call("POST", cardPath + "/move", {
            token: owner, params: cardParams, body: { status: "done", expectedVersion: card.version },
        });
        await call("POST", cardPath + "/archive", { token: owner, params: cardParams, body: { expectedVersion: done.version } });
    }
    const alreadyActive = await add(releaseNotes);
    await archive(await add(releaseGuide));

    const source = [
        "This backlog already tracks deployment.", "", "# Delivery",
        "- [ ] Write the deployment notes", "- [x] Already shipped", "- Write the deployment notes",
        "````md", "- [ ] Keep code examples off the board", "```", "- A shorter fence does not close the block", "````", "## Adoption ##",
        "+ [ ] Validate the release guide 📎", "* Move existing backlog notes", "    - Indented code", "- - -",
    ].join("\r\n");
    const previewPath = markdownImportPath + "/preview";
    const preview = (text = source) => call("POST", previewPath, { token: owner, params, body: { source: text } });
    await call("POST", previewPath, { token: agent, status: 403, params, body: { source } });
    await call("POST", previewPath, {
        token: owner, status: 400, params, body: { source: Array.from({ length: 51 }, (_, index) => `- Task ${index + 1}`).join("\n") },
    });
    await call("POST", previewPath, { token: owner, status: 400, params, body: { source: "é".repeat(9000) } });
    await call("POST", previewPath, { token: owner, status: 400, params, body: { source: "- Embedded\u0000control" } });
    const empty = await fetch(`${origin}/api/v1/projects/${slug}/imports/markdown`, {
        method: "POST",
        headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
        body: JSON.stringify({ source: "- [x] Already complete", expectedCandidates: [], requestId: "empty-confirm" }),
        signal: AbortSignal.timeout(10_000),
    });
    assert.equal(empty.status, 400);
    await empty.arrayBuffer();
    const literalTitle = "[Guide](https://example.test/guide)";
    const inline = await preview(`# Reference #\n- ${literalTitle}`);
    assert.deepEqual(inline.candidates, [{ line: 2, title: literalTitle, lane: "Reference" }]);

    const first = await preview();
    assert.deepEqual(first.candidates, [{ line: 13, ...releaseGuide }, { line: 14, ...moveNotes }]);
    for (const skipped of [
        { line: 1, reason: "not-a-task" }, { line: 4, reason: "already-active" }, { line: 5, reason: "completed" },
        { line: 6, reason: "duplicate-source" }, { line: 8, reason: "code-block" }, { line: 10, reason: "code-block" },
    ]) assert.ok(first.skipped.some((entry) => entry.line === skipped.line && entry.reason === skipped.reason), JSON.stringify(first.skipped));
    assert.deepEqual((await board()).cards.map((entry) => entry.id), [alreadyActive.id]);

    const newDuplicate = await add(releaseGuide);
    const stale = await call("POST", markdownImportPath, {
        token: owner, status: 409, params, body: { source, expectedCandidates: first.candidates, requestId: "stale-added-duplicate" },
    });
    assert.equal(stale.type, "urn:nagare:problem:preview-changed");
    assert.deepEqual((await board()).cards.map((entry) => entry.id), [alreadyActive.id, newDuplicate.id]);

    const second = await preview();
    assert.deepEqual(second.candidates, [{ line: 14, ...moveNotes }]);
    await archive(alreadyActive);
    await call("POST", markdownImportPath, {
        token: owner, status: 409, params, body: { source, expectedCandidates: second.candidates, requestId: "stale-removed-duplicate" },
    });
    assert.deepEqual((await board()).cards.map((entry) => entry.id), [newDuplicate.id]);

    const fresh = await preview();
    assert.deepEqual(fresh.candidates, [{ line: 4, ...releaseNotes }, { line: 14, ...moveNotes }]);
    const payload = { source, expectedCandidates: fresh.candidates, requestId: "confirmed-import" };
    await call("POST", markdownImportPath, { token: agent, status: 403, params, body: payload });
    const ownerEvent = await openEvents(t, owner);
    assert.deepEqual(await ownerEvent(), { type: "ready", data: {} });
    const importOnce = () => fetch(`${origin}/api/v1/projects/${slug}/imports/markdown`, {
        method: "POST",
        headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
    });
    const confirmations = await Promise.all([importOnce(), importOnce()]);
    assert.deepEqual(confirmations.map((response) => response.status).sort(), [200, 201]);
    const [receipt, retry] = await Promise.all(confirmations.map((response) => response.json()));
    assert.ok(validator.validate(contract.components.schemas.MarkdownReceipt, receipt), validator.errorsText());
    assert.deepEqual(receipt, retry);
    assert.deepEqual(await ownerEvent(), { type: "board", data: { project: slug } });
    const imported = (await board()).cards.filter((entry) => receipt.cardIds.includes(entry.id));
    assert.deepEqual(imported.map((entry) => entry.id), receipt.cardIds);
    assert.deepEqual(imported.map(({ title, lane }) => ({ title, lane })), [releaseNotes, moveNotes]);
    assert.deepEqual(imported.map((entry) => entry.rank), [newDuplicate.rank + 1, newDuplicate.rank + 2]);
    for (const entry of imported) {
        assert.equal(entry.status, "new");
        assert.equal(entry.version, 1);
        assert.equal(entry.description, "");
        assert.deepEqual(entry.tags, []);
        assert.equal(entry.archivedAt, null);
        assert.equal(entry.commentCount, 0);
        assert.equal(entry.attention, null);
    }

    const wrongSource = await call("POST", markdownImportPath, {
        token: owner, status: 409, params, body: { ...payload, source: source + "\n" },
    });
    assert.equal(wrongSource.type, "urn:nagare:problem:import-request-conflict");
    await archive(imported[0]);
    assert.deepEqual(await call("POST", markdownImportPath, { token: owner, params, body: payload }), receipt);

    const restartSource = "# Migration\n- [ ] Verify the import receipt after restart";
    const restartPreview = await preview(restartSource);
    await call("POST", markdownImportPath, {
        token: owner, status: 201, params,
        body: { source: restartSource, expectedCandidates: restartPreview.candidates, requestId: "persistence-receipt" },
    });
});

test("card relationships and checklist changes share scope, versions, and workflow rules across HTTP and MCP", async (t) => {
    const params = { project };
    const create = (title, target = project) => call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project: target }, body: { title, lane: "Feature verification" },
    });
    const read = (card) => call("GET", cardPath, { token: owner, params: { ...params, id: card.id } });
    const post = (card, route, body, status = 200, token = owner) => call("POST", cardPath + route, {
        token, status, params: { ...params, id: card.id }, body: { ...body, expectedVersion: card.version },
    });
    const relate = (card, action, relatedCard, status) => post(card, "/relationships", {
        action, ...(relatedCard ? { relatedCardId: relatedCard.id } : {}),
    }, status);
    const rpc = await connectMcp(origin, agent);
    let requestId = 1;
    const tool = async (name, args, isError = false) => {
        const result = await rpc({
            id: ++requestId, method: "tools/call", params: { name, arguments: { project, ...args } },
        });
        assert.equal(result.isError === true, isError, JSON.stringify(result));
        return isError ? result.content : result.structuredContent;
    };

    await call("POST", "/api/v1/projects", {
        token: owner, status: 201, body: { slug: "relationship-scope-check", name: "Relationship scope check" },
    });
    const foreign = await create("A card in another project", "relationship-scope-check");
    const parent = await create("Plan the verification release");
    const first = await create("Prepare verification inputs");
    const child = await create("Run verification checklist");
    const events = await openEvents(t, owner);
    assert.deepEqual(await events(), { type: "ready", data: {} });

    const parented = await tool("update_card_relationships", {
        cardId: child.id, expectedVersion: child.version, action: "set_parent", relatedCardId: parent.id,
    });
    assert.deepEqual(await events(), { type: "board", data: { project } });
    assert.equal(parented.parent.id, parent.id);
    assert.equal((await read(parent)).children[0].id, child.id);
    await relate(parent, "set_parent", child, 409);
    await relate(parented, "set_parent", foreign, 404);
    await relate(parented, "add_prerequisite", child, 409);

    const competing = await Promise.all([
        [parent, first], [first, parent],
    ].map(([subject, target]) => fetch(`${origin}/api/v1/projects/${project}/cards/${subject.id}/relationships`, {
        method: "POST",
        headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add_prerequisite", relatedCardId: target.id, expectedVersion: subject.version }),
        signal: AbortSignal.timeout(10_000),
    })));
    assert.deepEqual(competing.map((response) => response.status).sort(), [200, 409]);
    await Promise.all(competing.map((response) => response.arrayBuffer()));
    const winningCard = await read(competing[0].ok ? parent : first);
    const losingCard = competing[0].ok ? first : parent;
    await relate(winningCard, "remove_prerequisite", losingCard);

    const dependent = await relate(parented, "add_prerequisite", first);
    await relate(parented, "clear_parent", undefined, 409);
    assert.equal((await read(first)).dependents[0].id, child.id);
    const ready = await post(dependent, "/move", { status: "ready" });
    await post(ready, "/move", { status: "done" }, 409);
    const blocked = await tool("start_card", { cardId: child.id, expectedVersion: ready.version }, true);
    assert.match(blocked[0].text, /prerequisites/);
    const searched = await tool("search_cards", { q: child.title });
    assert.equal(searched.cards[0].blocked, true);
    assert.equal(searched.cards[0].needsAttention, false);
    const mergeDestination = await read(parent);
    const prerequisite = await read(first);
    await post(mergeDestination, "/merge", { sourceCardId: first.id, sourceExpectedVersion: prerequisite.version }, 409);

    const done = await post(prerequisite, "/move", { status: "done" });
    const archived = await post(done, "/archive", {});
    assert.equal((await read(child)).prerequisites[0].archived, true);
    const started = await tool("start_card", { cardId: child.id, expectedVersion: ready.version });
    const restored = await post(archived, "/restore", {});
    await post(restored, "/move", { status: "in_progress" });
    assert.equal((await read(child)).status, "in_progress");
    await post(started, "/move", { status: "releasing" }, 409);
    await post(started, "/reorder", {});

    const checklistCard = await read(child);
    const withItem = await post(checklistCard, "/checklist", { action: "add", text: " Review the output " });
    const item = withItem.checklist[0];
    assert.deepEqual(item, { id: item.id, text: "Review the output", checked: false, depth: 0 });
    const invalid = await fetch(`${origin}/api/v1/projects/${project}/cards/${child.id}/checklist`, {
        method: "POST",
        headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", text: "Unexpected checked field", checked: true, expectedVersion: withItem.version }),
        signal: AbortSignal.timeout(10_000),
    });
    assert.equal(invalid.status, 400);
    await invalid.arrayBuffer();
    const checkedCard = await tool("update_card_checklist", {
        cardId: child.id, expectedVersion: withItem.version, action: "set_checked", itemId: item.id, checked: true,
    });
    await post(withItem, "/checklist", { action: "remove", itemId: item.id }, 409);
    const uncheckedCard = await post(checkedCard, "/checklist", { action: "set_checked", itemId: item.id, checked: false });
    assert.equal(uncheckedCard.checklist[0].checked, false);
    const renamedCard = await post(uncheckedCard, "/checklist", { action: "rename", itemId: item.id, text: "Verify the output" });
    const persisted = await tool("update_card_checklist", {
        cardId: child.id, expectedVersion: renamedCard.version, action: "set_checked", itemId: item.id, checked: true,
    });
    assert.deepEqual((await read(child)).checklist, persisted.checklist);
    assert.equal(persisted.statusSince, started.statusSince);

    const split = await post(await read(parent), "/split", { cards: [{ title: "Record verification results" }] }, 201);
    assert.equal(split.children[0].parent.id, parent.id);
    assert.ok(split.card.children.some((entry) => entry.id === split.children[0].id));
});

test("scoped MCP bulk imports review and commit Markdown through the shared API", async (t) => {
    const rpc = await connectMcp(origin, agent);
    let id = 1;
    const tool = (name, args) => rpc({ id: ++id, method: "tools/call", params: { name, arguments: args } });
    const source = "# MCP bulk intake\n- [ ] Create review inventory\n- [x] Skip shipped work\n- Schedule follow-up";
    const preview = await tool("preview_markdown_import", { project, source });
    assert.notEqual(preview.isError, true, JSON.stringify(preview));
    const expectedCandidates = preview.structuredContent.candidates;
    assert.deepEqual(expectedCandidates.map((entry) => entry.title), ["Create review inventory", "Schedule follow-up"]);
    assert.deepEqual(preview.structuredContent.skipped, [{ line: 3, reason: "completed" }]);
    const outsideScope = await tool("preview_markdown_import", { project: "markdown-pilot-check", source });
    assert.equal(outsideScope.isError, true);

    const events = await openEvents(t, owner);
    assert.deepEqual(await events(), { type: "ready", data: {} });
    const args = { project, source, expectedCandidates, requestId: "mcp-bulk-intake" };
    const imported = await tool("import_markdown", args);
    assert.notEqual(imported.isError, true, JSON.stringify(imported));
    assert.deepEqual(await events(), { type: "board", data: { project } });
    assert.deepEqual((await tool("import_markdown", args)).structuredContent, imported.structuredContent);
    const blocked = await tool("import_markdown", { ...args, project: "markdown-pilot-check" });
    assert.equal(blocked.isError, true);
    const { cardIds } = imported.structuredContent;
    const { cards } = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const batch = cards.filter((card) => cardIds.includes(card.id));
    assert.deepEqual(batch.map((card) => card.id), cardIds);
    assert.ok(batch.every((card) => card.status === "new" && card.lane === "MCP bulk intake"));
    const { events: activity } = await call("GET", projectPath + "/activity", { token: owner, params: { project } });
    assert.equal(activity.filter((entry) => cardIds.includes(entry.cardId) && entry.actor === "agent" && entry.kind === "created").length, 2);
});

test("card run snapshots share the HTTP, MCP and live board views", async (t) => {
    const newCard = await call("POST", projectPath + "/cards", {
        token: owner, status: 201, params: { project }, body: { title: "Track agent usage across runs" },
    });
    assert.deepEqual(newCard.agentUsageByClient, []);
    const params = { project, id: newCard.id };
    const card = await call("POST", cardPath + "/move", {
        token: owner, params, body: { status: "in_progress", expectedVersion: newCard.version },
    });
    const readCard = () => call("GET", cardPath, { token: owner, params });
    const report = (body, status = 200) => call("POST", runsPath, { token: agent, params, body, status });
    const snapshot = {
        runId: "contract-claude-run",
        client: "claude_code",
        sequence: 1,
        state: "active",
        estimateMinutes: { min: 10, max: 20 },
        usage: [{ model: "claude-example", inputTokens: 110, outputTokens: 23, cachedInputTokens: 90 }],
    };
    const rpc = await connectMcp(origin, agent);
    const tool = (id, name, args) => rpc({ id, method: "tools/call", params: { name, arguments: args } });
    const event = await openEvents(t, owner);
    assert.deepEqual(await event(), { type: "ready", data: {} });

    const first = await tool(2, "report_card_run", { project, cardId: card.id, ...snapshot });
    assert.notEqual(first.isError, true, JSON.stringify(first));
    assert.deepEqual(first.structuredContent, { recorded: true });
    assert.deepEqual(await event(), { type: "board", data: { project } });
    const active = await readCard();
    assert.equal(active.agentRun.state, "active");
    assert.deepEqual(active.agentRun.estimateMinutes, snapshot.estimateMinutes);
    assert.equal(Date.parse(active.agentRun.expiresAt) - Date.parse(active.agentRun.updatedAt), 120_000);
    assert.equal(active.agentRun.runId, undefined);
    assert.equal(active.version, card.version);
    assert.equal(active.statusSince, card.statusSince);
    assert.equal(active.updatedAt, card.updatedAt);
    assert.equal(active.rank, card.rank);
    assert.equal(active.agentUsage[0].cachedInputTokens, 90);

    assert.deepEqual(await report(snapshot), { recorded: false });
    assert.deepEqual(await readCard(), active);
    await report({ ...snapshot, state: "idle" }, 409);
    await call("POST", runsPath, { token: agent, params: { ...params, project: "other-project" }, body: snapshot, status: 403 });

    await report({
        ...snapshot, runId: "contract-codex-run", client: "codex", state: "finished", estimateMinutes: null,
        usage: [
            { model: "claude-example", inputTokens: 25, outputTokens: 7, reasoningOutputTokens: 2 },
            { model: null, inputTokens: 75, outputTokens: 11, reasoningOutputTokens: 4 },
        ],
    });
    await report({
        ...snapshot, runId: "contract-earlier-claude-run", state: "finished", estimateMinutes: null,
        usage: [{ model: "claude-example", inputTokens: 20, outputTokens: 4 }],
    });
    await report({
        ...snapshot, runId: "contract-other-run", client: "other", state: "finished", estimateMinutes: null,
        usage: [{ model: null, inputTokens: 8, outputTokens: 3, cacheWriteInputTokens: 5 }],
    });
    const beforeHeartbeat = await readCard();
    assert.equal(beforeHeartbeat.agentRun.client, "claude_code");
    await report({ ...snapshot, sequence: 2, state: "idle" });
    const afterHeartbeat = await readCard();
    assert.equal(afterHeartbeat.agentRun.state, "idle");
    assert.deepEqual(afterHeartbeat.agentUsageByClient, beforeHeartbeat.agentUsageByClient);
    await report(snapshot, 409);
    const feedback = await call("POST", cardPath + "/move", {
        token: agent, params, body: { status: "feedback", expectedVersion: card.version },
    });
    const finished = {
        ...snapshot, sequence: 3, state: "finished", estimateMinutes: null,
        usage: [{ model: "claude-example", inputTokens: 132, outputTokens: 29, cachedInputTokens: 105, cacheWriteInputTokens: 20 }],
    };
    assert.deepEqual(await report(finished), { recorded: true });
    assert.deepEqual(await report(finished), { recorded: false });
    await report({ ...snapshot, sequence: 4 }, 409);
    const completed = await readCard();
    assert.equal(completed.version, feedback.version);
    assert.equal(completed.agentRun.state, "finished");
    assert.deepEqual(completed.agentUsage, [
        { model: "claude-example", inputTokens: 177, outputTokens: 40, cachedInputTokens: 105, cacheWriteInputTokens: 20, reasoningOutputTokens: 2 },
        { model: null, inputTokens: 83, outputTokens: 14, cachedInputTokens: null, cacheWriteInputTokens: 5, reasoningOutputTokens: 4 },
    ]);
    assert.deepEqual(completed.agentUsageByClient, [
        { client: "claude_code", model: "claude-example", inputTokens: 152, outputTokens: 33, cachedInputTokens: 105, cacheWriteInputTokens: 20, reasoningOutputTokens: null },
        { client: "codex", model: "claude-example", inputTokens: 25, outputTokens: 7, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: 2 },
        { client: "codex", model: null, inputTokens: 75, outputTokens: 11, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningOutputTokens: 4 },
        { client: "other", model: null, inputTokens: 8, outputTokens: 3, cachedInputTokens: null, cacheWriteInputTokens: 5, reasoningOutputTokens: null },
    ]);
    const mcpCard = await tool(3, "get_card", { project, cardId: card.id });
    assert.notEqual(mcpCard.isError, true, JSON.stringify(mcpCard));
    assert.deepEqual(mcpCard.structuredContent.agentUsage, completed.agentUsage);
    assert.deepEqual(mcpCard.structuredContent.agentUsageByClient, completed.agentUsageByClient);
    const board = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const boardCard = board.cards.find(({ id }) => id === card.id);
    assert.deepEqual(boardCard.agentUsage, completed.agentUsage);
    assert.deepEqual(boardCard.agentUsageByClient, completed.agentUsageByClient);
});

test("MCP writes notify the browser stream and use the same board API", async (t) => {
    const ownerEvent = await openEvents(t, owner);
    assert.deepEqual(await ownerEvent(), { type: "ready", data: {} });
    const changed = { type: "board", data: { project } };

    const rpc = await connectMcp(origin, agent);
    const list = await rpc({ id: 2, method: "tools/list" });
    assert.ok(list.tools.some((tool) => tool.name === "create_card"));
    const created = await rpc({
        id: 3,
        method: "tools/call",
        params: {
            name: "create_card",
            arguments: { project, title: "Card registered over MCP", description: "Open the migration guide 📋.", tags: ["MCP", "docs"] },
        },
    });
    assert.notEqual(created.isError, true, JSON.stringify(created));
    assert.deepEqual(await ownerEvent(), changed);
    const { cards } = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const card = cards.find((item) => item.title === "Card registered over MCP");
    assert.ok(card);
    assert.equal(card.description, "Open the migration guide 📋.");
    assert.deepEqual(card.tags, ["MCP", "docs"]);
    const params = { project, id: card.id };
    const ready = await call("POST", cardPath + "/move", {
        token: owner, params, body: { status: "ready", expectedVersion: card.version },
    });
    assert.deepEqual(await ownerEvent(), changed);
    const started = await rpc({
        id: 4,
        method: "tools/call",
        params: { name: "start_card", arguments: { project, cardId: card.id, expectedVersion: ready.version } },
    });
    assert.notEqual(started.isError, true, JSON.stringify(started));
    assert.deepEqual(await ownerEvent(), changed);

    const question = "Which project should own this?";
    const attention = await rpc({
        id: 5,
        method: "tools/call",
        params: {
            name: "request_attention",
            arguments: { project, cardId: card.id, question, blocking: false, expectedVersion: started.structuredContent.version },
        },
    });
    assert.notEqual(attention.isError, true, JSON.stringify(attention));
    assert.deepEqual(await ownerEvent(), changed);
    const { cards: withQuestion } = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const questioned = withQuestion.find((item) => item.id === card.id);
    assert.equal(questioned.attention.question, question);
    const answer = "Keep it in this project.";
    const resolved = await call("POST", cardPath + "/attention/resolve", {
        token: owner, params, body: { answer, expectedVersion: questioned.version },
    });
    assert.deepEqual(await ownerEvent(), changed);
    const cleared = await rpc({
        id: 6,
        method: "tools/call",
        params: {
            name: "update_card_details",
            arguments: { project, cardId: card.id, description: "", tags: [], expectedVersion: resolved.version },
        },
    });
    assert.notEqual(cleared.isError, true, JSON.stringify(cleared));
    assert.deepEqual(await ownerEvent(), changed);
    const listed = await rpc({
        id: 7,
        method: "tools/call",
        params: { name: "list_cards", arguments: { project } },
    });
    assert.notEqual(listed.isError, true, JSON.stringify(listed));
    const listedCard = listed.structuredContent.cards.find((item) => item.id === card.id);
    assert.equal(listedCard.lastAnswer, answer);
    assert.equal(listedCard.description, "");
    assert.deepEqual(listedCard.tags, []);

    const posted = await rpc({
        id: 8,
        method: "tools/call",
        params: { name: "add_comment", arguments: { project, cardId: card.id, body: "Saved the follow-up context.", requestId: "mcp-follow-up" } },
    });
    assert.notEqual(posted.isError, true, JSON.stringify(posted));
    assert.deepEqual(await ownerEvent(), changed);
    assert.equal(posted.structuredContent.card.version, listedCard.version);
    const comments = await rpc({
        id: 9,
        method: "tools/call",
        params: { name: "list_comments", arguments: { project, cardId: card.id } },
    });
    assert.notEqual(comments.isError, true, JSON.stringify(comments));
    assert.deepEqual(comments.structuredContent, { comments: [posted.structuredContent.comment], nextBefore: null });
});

test("gateway rejects a browser request from another origin", async () => {
    for (const path of ["/api/v1/projects", "/api/v1/events"]) {
        const response = await fetch(origin + path, {
            headers: { Origin: "https://example.invalid", Authorization: "Bearer " + owner },
        });
        assert.equal(response.status, 403);
    }
});

test("owner-managed tokens isolate projects over HTTP and MCP and revoke independently", async (t) => {
    const first = { project: "token-first-project" };
    const second = { project: "token-second-project" };
    for (const [params, name] of [[first, "First token project"], [second, "Second token project"]]) {
        await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug: params.project, name } });
    }
    assert.deepEqual(await call("GET", "/api/v1/session", { token: owner }), { actor: "owner", project: null });
    assert.deepEqual(await call("GET", "/api/v1/session", { token: agent }), { actor: "agent", project });

    const create = (params, label) => call("POST", agentTokensPath, { token: owner, status: 201, params, body: { label } });
    await call("GET", agentTokensPath, { token: owner, status: 404, params: { project: "unknown-token-project" } });
    await call("POST", agentTokensPath, { token: owner, status: 400, params: first, body: { label: "  " } });
    const [aleph, spare, nagare] = await Promise.all([
        create(first, "  First coding agent  "),
        create(first, "Spare coding agent"),
        create(second, "Second coding agent"),
    ]);
    assert.equal(aleph.credential.label, "First coding agent");
    assert.equal(aleph.credential.revokedAt, null);
    assert.ok(new Set([aleph.token, spare.token, nagare.token]).size === 3, "every credential has its own secret");
    assert.deepEqual(await call("GET", "/api/v1/session", { token: aleph.token }), { actor: "agent", project: first.project });
    assert.deepEqual(await call("GET", "/api/v1/session", { token: nagare.token }), { actor: "agent", project: second.project });
    await call("GET", projectPath + "/board", { token: aleph.token, params: first });
    await call("GET", projectPath + "/board", { token: aleph.token, status: 403, params: second });
    await call("GET", agentTokensPath, { token: aleph.token, status: 403, params: first });
    await call("POST", agentTokensPath, { token: aleph.token, status: 403, params: first, body: { label: "Denied" } });
    await call("POST", revokeTokenPath, { token: aleph.token, status: 403, params: { ...first, id: spare.credential.id } });

    const list = (params) => call("GET", agentTokensPath, { token: owner, params });
    const listFirst = await list(first);
    assert.ok(!JSON.stringify(listFirst).includes(aleph.token), "listing never returns the secret");
    assert.deepEqual(listFirst.tokens.map(({ id }) => id).sort(), [aleph.credential.id, spare.credential.id].sort());
    assert.deepEqual((await list(second)).tokens, [nagare.credential]);
    await assert.rejects(() => connectMcp(origin, owner), /invalid_token/);

    const [firstMcp, secondMcp] = await Promise.all([connectMcp(origin, aleph.token), connectMcp(origin, nagare.token)]);
    const listProjects = (rpc, id) => rpc({ id, method: "tools/call", params: { name: "list_projects", arguments: {} } });
    const scopes = await Promise.all([listProjects(firstMcp, 2), listProjects(secondMcp, 2)]);
    assert.deepEqual(scopes.map((result) => result.structuredContent.projects.map(({ slug }) => slug)), [[first.project], [second.project]]);
    const outside = await firstMcp({ id: 3, method: "tools/call", params: { name: "list_cards", arguments: second } });
    assert.equal(outside.isError, true);

    const events = await openEvents(t, aleph.token);
    assert.deepEqual(await events(), { type: "ready", data: {} });
    const id = aleph.credential.id;
    await call("POST", revokeTokenPath, { token: owner, status: 404, params: { ...second, id } });
    const revoke = () => call("POST", revokeTokenPath, { token: owner, params: { ...first, id } });
    const revoked = await revoke();
    assert.ok(revoked.revokedAt);
    assert.deepEqual(revoked, { ...aleph.credential, revokedAt: revoked.revokedAt });
    assert.deepEqual(await revoke(), revoked);
    assert.deepEqual((await list(first)).tokens.find((entry) => entry.id === id), revoked);
    await assert.rejects(events, /terminated|SSE disconnected/);
    await call("GET", "/api/v1/session", { token: aleph.token, status: 401 });
    await assert.rejects(() => firstMcp({ id: 4, method: "tools/list" }), /invalid_token/);
    assert.equal((await listProjects(secondMcp, 3)).structuredContent.projects[0].slug, second.project);
    await call("GET", projectPath + "/board", { token: spare.token, params: first });
});

async function workflowFixture(slug, name) {
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug, name } });
    const params = { project: slug };
    const credential = await call("POST", agentTokensPath, {
        token: owner, status: 201, params, body: { label: name + " agent" },
    });
    const token = credential.token;
    const create = (title, lane, extra = {}) => call("POST", projectPath + "/cards", {
        token, params, status: 201, body: { title, lane, ...extra },
    });
    return { params, token, create };
}

test("owner activity attributes managed writes and retains the original credential on retry", async () => {
    const params = { project: "credential-attribution" };
    await call("POST", "/api/v1/projects", {
        token: owner, status: 201, body: { slug: params.project, name: "Credential attribution" },
    });
    const createCredential = () => call("POST", agentTokensPath, {
        token: owner, status: 201, params, body: { label: "Coding agent" },
    });
    const [first, second] = await Promise.all([createCredential(), createCredential()]);
    const rpc = await connectMcp(origin, second.token);
    const invoke = (id, name, args) => rpc({ id, method: "tools/call", params: { name, arguments: { ...params, ...args } } });

    const card = await call("POST", projectPath + "/cards", {
        token: first.token, status: 201, params, body: { title: "Record the credential behind this task" },
    });
    const cardParams = { ...params, id: card.id };
    const ready = await call("POST", cardPath + "/move", {
        token: owner, params: cardParams, body: { status: "ready", expectedVersion: card.version },
    });
    const started = await invoke(2, "start_card", { cardId: card.id, expectedVersion: ready.version });
    assert.notEqual(started.isError, true);
    const note = { body: "Write once.", requestId: "credential-attribution-note" };
    const posted = await call("POST", commentsPath, { token: first.token, status: 201, params: cardParams, body: note });
    const replay = await invoke(3, "add_comment", { cardId: card.id, ...note });
    assert.notEqual(replay.isError, true);
    assert.deepEqual(replay.structuredContent.comment, posted.comment);

    const imports = projectPath + "/imports/structured";
    const batch = { requestId: "credential-attribution-import", cards: [{ ref: "one", title: "Imported with attribution", status: "ready" }] };
    const imported = await call("POST", imports, { token: second.token, params, status: 201, body: batch });
    assert.deepEqual(await call("POST", imports, { token: first.token, params, body: batch }), imported);
    const [importedId] = imported.cardIds;

    const activity = (token) => call("GET", projectPath + "/activity", { token, params });
    const { events: before } = await activity(owner);
    const id = first.credential.id;
    await call("POST", revokeTokenPath, { token: owner, params: { ...params, id } });
    const { events: after } = await activity(owner);
    assert.deepEqual(after, before);
    const attribution = (cardId) => after.filter((event) => event.cardId === cardId)
        .map(({ kind, actor, agentTokenId }) => [kind, actor, agentTokenId]);
    assert.deepEqual(attribution(card.id), [
        ["comment_added", "agent", id],
        ["moved", "agent", second.credential.id],
        ["ready", "owner", null],
        ["moved", "owner", null],
        ["created", "agent", id],
    ]);
    assert.deepEqual(attribution(importedId), [
        ["ready", "agent", second.credential.id],
        ["created", "agent", second.credential.id],
    ]);
    assert.ok((await activity(second.token)).events.every(({ agentTokenId }) => agentTokenId === null));
    const tool = await invoke(4, "list_activity", {});
    assert.notEqual(tool.isError, true);
    assert.deepEqual(JSON.parse(tool.content[0].text), tool.structuredContent);
    assert.ok(tool.structuredContent.events.every((event) => !Object.hasOwn(event, "agentTokenId")));
    assert.ok(after.every((event) => !Object.hasOwn(event, "token") && !Object.hasOwn(event, "tokenDigest")));
    assert.ok([first, second].every(({ token }) => !JSON.stringify(after).includes(token)));
});

test("owner acceptance, feedback, and release gates govern HTTP and MCP moves", async () => {
    const { params, token, create } = await workflowFixture("agent-status-check", "Agent status check");
    const idea = await create("Ship the update", "Delivery");
    const cardParams = { ...params, id: idea.id };
    const rpc = await connectMcp(origin, token);
    let id = 2;
    const invoke = (name, args) => rpc({
        id: id++, method: "tools/call", params: { name, arguments: { ...params, ...args } },
    });
    const move = async (card, status) => {
        const result = await invoke("move_card", { cardId: card.id, status, expectedVersion: card.version });
        assert.notEqual(result.isError, true, JSON.stringify(result));
        assert.equal(result.structuredContent.status, status);
        return result.structuredContent;
    };
    const moveAs = (actor, card, status, responseStatus = 200, extra = {}) => call("POST", cardPath + "/move", {
        token: actor, status: responseStatus, params: cardParams, body: { status, expectedVersion: card.version, ...extra },
    });
    const question = (card, blocking) => call("POST", cardPath + "/attention", {
        token, params: cardParams, body: { expectedVersion: card.version, question: "Can we release today?", blocking },
    });
    const resolve = (card) => call("POST", cardPath + "/attention/resolve", {
        token: owner, params: cardParams, body: { expectedVersion: card.version, answer: "Release today." },
    });

    for (const status of ["accepted", "ready"]) {
        const denied = await invoke("move_card", { cardId: idea.id, status, expectedVersion: idea.version });
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /Only the owner/);
    }
    const accepted = await moveAs(owner, idea, "accepted");
    const premature = await invoke("start_card", { cardId: idea.id, expectedVersion: accepted.version });
    assert.equal(premature.isError, true);
    assert.match(premature.content[0].text, /expected status/);
    const ready = await move(accepted, "ready");
    const started = await invoke("start_card", { cardId: idea.id, expectedVersion: ready.version });
    assert.notEqual(started.isError, true, JSON.stringify(started));
    assert.equal(started.structuredContent.status, "in_progress");

    await moveAs(token, started.structuredContent, "done", 403);
    const deniedRelease = await invoke("move_card", {
        cardId: idea.id, status: "releasing", expectedVersion: started.structuredContent.version,
    });
    assert.equal(deniedRelease.isError, true);

    const held = await move(started.structuredContent, "on_hold");
    const nonblocking = await question(held, false);
    const feedback = await move(nonblocking, "feedback");
    assert.deepEqual(feedback.attention, nonblocking.attention);
    const waiting = await resolve(feedback);
    for (const status of ["new", "accepted", "ready", "in_progress", "on_hold", "releasing", "done"]) {
        await moveAs(token, waiting, status, 403);
    }
    const reviewQueue = await invoke("list_cards", { status: "feedback" });
    assert.deepEqual(reviewQueue.structuredContent.cards.map(({ id }) => id), [idea.id]);
    const filtered = await call("GET", projectPath + "/cards", { token, params, query: { status: "feedback" } });
    assert.deepEqual(filtered.cards.map(({ id }) => id), [idea.id]);

    const changesPath = projectPath + "/changes";
    const { cursor } = await call("GET", changesPath, { token, params });
    const note = "Cover the rollback path before releasing.";
    await moveAs(owner, waiting, "ready", 400, { feedback: "  " });
    await moveAs(owner, waiting, "ready", 409, { feedback: note, beforeCardId: idea.id });
    await moveAs(owner, waiting, "releasing", 400, { feedback: note });
    const readComments = () => call("GET", commentsPath, { token, params: cardParams });
    assert.deepEqual((await readComments()).comments, []);
    const rework = await moveAs(owner, waiting, "ready", 200, { feedback: "  " + note + "\n" });
    assert.equal(rework.commentCount, 1);
    await moveAs(owner, waiting, "ready", 409, { feedback: note });
    assert.deepEqual((await readComments()).comments.map(({ body, author }) => ({ body, author })), [
        { body: note, author: "owner" },
    ]);
    const { events } = await call("GET", changesPath, { token, params, query: { after: cursor } });
    assert.deepEqual(events.map(({ kind, actor, cardId }) => ({ kind, actor, cardId })), [
        { kind: "comment_added", actor: "owner", cardId: idea.id },
        { kind: "moved", actor: "owner", cardId: idea.id },
        { kind: "ready", actor: "owner", cardId: idea.id },
    ]);

    const submitted = await move(await move(rework, "in_progress"), "feedback");
    const pollStatus = async (cursor) => {
        const result = await eventRequest(origin, token, "events/poll", {
            name: "card.status_changed", arguments: { ...params, cardId: idea.id, actor: "owner" },
            ...(cursor ? { cursor } : {}),
        });
        assert.ok(result.result, JSON.stringify(result));
        return result.result;
    };
    const approvalStart = await pollStatus();
    const releasing = await moveAs(owner, submitted, "releasing");
    const approval = await pollStatus(approvalStart.cursor);
    assert.deepEqual(approval.events.map(({ data }) => data), [
        { ...params, cardId: idea.id, actor: "owner", kind: "moved", fromStatus: "feedback", status: "releasing" },
    ]);
    const blocked = await question(releasing, true);
    const rejected = await moveAs(token, blocked, "done", 409);
    assert.equal(rejected.type, "urn:nagare:problem:owner-feedback-required");
    const done = await move(await resolve(blocked), "done");
    assert.equal(done.lastAnswer, "Release today.");
    const outside = await invoke("move_card", { project, cardId: idea.id, status: "ready", expectedVersion: done.version });
    assert.equal(outside.isError, true);
});

test("only the owner can archive, merge away, or restore a card in Feedback", async () => {
    const { params, token, create } = await workflowFixture("feedback-archive-check", "Feedback archive check");
    const card = await create("Await an owner cancellation decision", "Delivery");
    const destination = await create("Keep the delivery follow-up", "Delivery");
    const cardParams = { ...params, id: card.id };
    const write = (route, actor, body, status = 200, target = cardParams) => call("POST", cardPath + route, {
        token: actor, params: target, status, body,
    });
    const reviewed = await write("/move", owner, { status: "feedback", expectedVersion: card.version });
    const reordered = await write("/move", token, { status: "feedback", expectedVersion: reviewed.version });
    assert.equal(reordered.status, "feedback");
    await write("/archive", token, { expectedVersion: reordered.version }, 403);
    await write("/merge", token, {
        expectedVersion: destination.version, sourceCardId: card.id, sourceExpectedVersion: reordered.version,
    }, 403, { ...params, id: destination.id });
    const archived = await write("/archive", owner, { expectedVersion: reordered.version });
    assert.equal(archived.status, "feedback");
    assert.ok(archived.archivedAt);
    await write("/restore", token, { expectedVersion: archived.version }, 403);
    const restored = await write("/restore", owner, { expectedVersion: archived.version });
    assert.equal(restored.status, "feedback");
    assert.equal(restored.archivedAt, null);
});

test("move and reorder use valid placement anchors and preserve sibling versions", async () => {
    const { params, token, create } = await workflowFixture("rank-placement", "Rank placement");
    const outside = await workflowFixture("rank-placement-outside", "Other project ranks");
    const subject = await create("Place this card", "Planning");
    const wrongStatus = await create("Stay in New", "Planning");
    const status = "accepted";
    const move = (card, options = {}, scope = params) => call("POST", cardPath + "/move", {
        token: owner, params: { ...scope, id: card.id }, body: { expectedVersion: card.version, status, ...options },
    });
    const reorder = (card, options = {}) => call("POST", cardPath + "/reorder", {
        token, params: { ...params, id: card.id }, body: { expectedVersion: card.version, ...options },
    });
    const anchor = await move(await create("Destination anchor", "Delivery"));
    const sibling = await move(await create("Destination sibling", "Support"));
    const archived = await move(await create("Archived anchor", "Delivery"));
    await call("POST", cardPath + "/archive", {
        token: owner, params: { ...params, id: archived.id }, body: { expectedVersion: archived.version },
    });
    const foreign = await move(await outside.create("Other project anchor", "Delivery"), {}, outside.params);
    const changes = projectPath + "/changes";
    const { cursor } = await call("GET", changes, { token, params });
    const currentRanks = async () => (await call("GET", projectPath + "/board", { token, params })).cards
        .filter(card => card.status === status).map(({ id, rank, version }) => ({ id, rank, version }));
    const rank = (card, value = card.rank) => ({ id: card.id, rank: value, version: card.version });

    const moved = await move(subject, { beforeCardId: anchor.id });
    assert.equal(moved.version, subject.version + 1);
    assert.deepEqual(await currentRanks(), [rank(moved, 1), rank(anchor, 2), rank(sibling, 3)]);
    const reordered = await reorder(moved, { beforeCardId: sibling.id });
    assert.equal(reordered.version, moved.version + 1);
    assert.equal(reordered.statusSince, moved.statusSince);
    assert.deepEqual(await currentRanks(), [rank(anchor, 2), rank(reordered, 3), rank(sibling, 4)]);
    const appended = await reorder(reordered);
    const alreadyLast = await reorder(appended);
    assert.equal(alreadyLast.rank, appended.rank);
    assert.equal(alreadyLast.version, appended.version + 1);
    assert.equal(alreadyLast.statusSince, moved.statusSince);

    for (const [action, fields] of [["move", { status }], ["reorder", {}]]) {
        for (const beforeCardId of [alreadyLast.id, wrongStatus.id, archived.id, foreign.id]) {
            const conflict = await call("POST", cardPath + "/" + action, {
                token: owner, params: { ...params, id: alreadyLast.id }, status: 409,
                body: { expectedVersion: alreadyLast.version, beforeCardId, ...fields },
            });
            assert.equal(conflict.type, "urn:nagare:problem:placement-changed");
        }
    }

    assert.deepEqual(await currentRanks(), [rank(anchor, 2), rank(sibling, 4), rank(alreadyLast, 5)]);
    const savedArchive = await call("GET", cardPath, { token: owner, params: { ...params, id: archived.id } });
    assert.equal(savedArchive.rank, archived.rank);
    const { events } = await call("GET", changes, { token, params, query: { after: cursor } });
    assert.deepEqual(events.map(({ kind, actor, cardId, fromStatus, status }) => [kind, actor, cardId, fromStatus, status]), [
        ["moved", "owner", subject.id, "new", status],
        ["moved", "agent", subject.id, status, status],
        ["moved", "agent", subject.id, status, status],
        ["moved", "agent", subject.id, status, status],
    ]);
});

test("scoped agents edit, reorder, merge, split, and browse cards with retained history", async () => {
    const { params, token, create } = await workflowFixture("card-workflow-check", "Card workflow check");
    const destination = await create("Review the delivery", "Planning", { description: "Check the 50% target", tags: ["delivery"] });
    const source = await create("Keep source discussion", "Work", { description: "Vendor notes", tags: ["vendor"] });
    const cardParams = { ...params, id: destination.id };
    const sourceParams = { ...params, id: source.id };
    const overview = await call("GET", projectPath + "/overview", { token, params });
    assert.equal(overview.totalCards, 2);

    const renamed = await call("POST", cardPath + "/details", {
        token, params: cardParams, body: { expectedVersion: destination.version, title: "Review the revised delivery", lane: "Work" },
    });
    assert.deepEqual([renamed.description, renamed.tags, renamed.rank, renamed.statusSince],
        [destination.description, destination.tags, destination.rank, destination.statusSince]);
    const stale = await call("POST", cardPath + "/reorder", {
        token, params: cardParams, status: 409, body: { expectedVersion: destination.version },
    });
    assert.equal(stale.type, "urn:nagare:problem:stale-card");
    const reordered = await call("POST", cardPath + "/reorder", { token, params: cardParams, body: { expectedVersion: renamed.version } });
    assert.equal(reordered.statusSince, renamed.statusSince);
    assert.deepEqual((await call("GET", projectPath + "/board", { token, params })).cards.map(({ id }) => id), [source.id, destination.id]);

    const moving = await call("POST", cardPath + "/move", {
        token: owner, params: sourceParams, body: { status: "releasing", expectedVersion: source.version },
    });
    await call("POST", commentsPath, { token, params: sourceParams, status: 201, body: { requestId: "retained-note", body: "Retain this note." } });
    const waiting = await call("POST", cardPath + "/attention", {
        token, params: sourceParams, body: { question: "Can these notes move?", blocking: true, expectedVersion: moving.version },
    });
    const mergeBody = { expectedVersion: reordered.version, sourceCardId: source.id, sourceExpectedVersion: waiting.version };
    const denied = await call("POST", cardPath + "/merge", { token, params: cardParams, status: 409, body: mergeBody });
    assert.equal(denied.type, "urn:nagare:problem:source-attention-open");
    assert.equal((await call("GET", cardPath, { token, params: cardParams })).version, reordered.version);
    const answered = await call("POST", cardPath + "/attention/resolve", {
        token: owner, params: sourceParams, body: { answer: "Keep the source history.", expectedVersion: waiting.version },
    });
    const merged = await call("POST", cardPath + "/merge", {
        token, params: cardParams, body: { ...mergeBody, sourceExpectedVersion: answered.version },
    });
    assert.equal(merged.card.id, destination.id);
    assert.equal(merged.card.status, "new");
    assert.match(merged.card.description, /Vendor notes/);
    assert.deepEqual(merged.card.tags, ["delivery", "vendor"]);
    assert.ok(merged.source.archivedAt);
    assert.equal(merged.source.status, "releasing");
    assert.equal(merged.source.commentCount, 1);
    assert.equal(merged.source.lastAnswer, "Keep the source history.");
    assert.ok((await call("GET", cardPath, { token, params: sourceParams })).archivedAt);
    assert.equal((await call("GET", cardPath, { token: owner, params: sourceParams })).commentCount, 1);

    const splitBody = { expectedVersion: merged.card.version, remainingDescription: "Keep the delivery review", cards: [
        { title: "Check the 50% target", tags: ["delivery"] }, { title: "Ask the vendor", lane: "Follow-up" },
    ] };
    const split = await call("POST", cardPath + "/split", { token, params: cardParams, status: 201, body: splitBody });
    assert.equal(split.card.description, splitBody.remainingDescription);
    assert.deepEqual(split.children.map(({ title, lane, status }) => [title, lane, status]), [
        ["Check the 50% target", "Work", "new"], ["Ask the vendor", "Follow-up", "new"],
    ]);
    await call("POST", cardPath + "/split", { token, params: cardParams, status: 409, body: splitBody });
    const search = await call("GET", projectPath + "/cards", { token, params, query: { q: "50% TARGET", tag: "delivery" } });
    assert.deepEqual(search.cards.map(({ id }) => id), [split.children[0].id]);
    const firstPage = await call("GET", projectPath + "/cards", { token, params, query: { limit: 1 } });
    const nextPage = await call("GET", projectPath + "/cards", { token, params, query: { limit: 1, before: firstPage.nextBefore } });
    assert.notEqual(firstPage.cards[0].id, nextPage.cards[0].id);
    assert.equal((await call("GET", projectPath + "/overview", { token, params })).totalCards, 3);

    const after = overview.activityCursor;
    let before;
    const events = [];
    do {
        const page = await call("GET", projectPath + "/activity", { token, params, query: { after, limit: 2, ...(before ? { before } : {}) } });
        events.push(...page.events);
        before = page.nextBefore;
    } while (before);
    assert.equal(new Set(events.map(({ id }) => id)).size, events.length);
    const absorbed = events.find(({ kind }) => kind === "merged_into");
    assert.deepEqual([absorbed?.cardId, absorbed?.title, absorbed?.detail], [null, null, ""]);
    assert.equal(events.find(({ kind }) => kind === "merged")?.detail, "");
    assert.ok(events.some(({ kind }) => kind === "split_from"));
    const restored = await call("POST", cardPath + "/restore", {
        token: owner, params: sourceParams, body: { expectedVersion: merged.source.version },
    });
    assert.equal(restored.status, "releasing");
    assert.equal(restored.lastAnswer, "Keep the source history.");
});

test("lane changes persist ordering, keep card status and rank, and reject stale selections", async () => {
    const { params, token, create } = await workflowFixture("lane-workflow-check", "Lane workflow check");
    const alpha = await create("Alpha task", "Alpha");
    const beta = await create("First beta task", "Beta");
    const otherBeta = await create("Keep this beta task", "Beta");
    const gamma = await create("Gamma task", "Gamma");
    const moving = await call("POST", cardPath + "/move", {
        token: owner, params: { ...params, id: gamma.id }, body: { status: "in_progress", expectedVersion: gamma.version },
    });
    const lanes = projectPath + "/lanes";
    const initial = await call("GET", lanes, { params, token });
    assert.deepEqual(initial.lanes, ["Alpha", "Beta", "Gamma"]);
    const ordered = await call("POST", lanes + "/reorder", {
        params, token, body: { expectedRevision: initial.revision, lane: "Gamma", beforeLane: "Alpha" },
    });
    assert.deepEqual(ordered.lanes, ["Gamma", "Alpha", "Beta"]);
    assert.deepEqual((await call("GET", projectPath + "/board", { params, token })).lanes, ordered.lanes);
    await call("POST", lanes + "/merge", {
        params, token, status: 409, body: { expectedRevision: initial.revision, source: "Gamma", target: "Beta" },
    });
    const merged = await call("POST", lanes + "/merge", {
        params, token, body: { expectedRevision: ordered.revision, source: "Gamma", target: "Beta" },
    });
    const moved = await call("GET", cardPath, { params: { ...params, id: gamma.id }, token });
    assert.deepEqual([moved.lane, moved.rank, moved.status, moved.statusSince], ["Beta", moving.rank, moving.status, moving.statusSince]);
    assert.equal(moved.version, moving.version + 1);
    await call("POST", lanes + "/split", {
        params, token, status: 409, body: { expectedRevision: merged.revision, source: "Beta", lane: "Review", cardIds: [beta.id, alpha.id] },
    });
    assert.deepEqual(await call("GET", lanes, { params, token }), merged);

    const rpc = await connectMcp(origin, token);
    const invoke = async (id, name, args) => rpc({ id, method: "tools/call", params: { name, arguments: { ...params, ...args } } });
    const split = await invoke(2, "split_lane", { expectedRevision: merged.revision, source: "Beta", lane: "Review", cardIds: [beta.id, gamma.id] });
    assert.notEqual(split.isError, true);
    assert.deepEqual(split.structuredContent.lanes, ["Alpha", "Beta", "Review"]);
    const result = await invoke(3, "search_cards", { lane: "Beta" });
    assert.deepEqual(result.structuredContent.cards.map(({ id }) => id), [otherBeta.id]);
    const summary = await invoke(4, "get_project_overview", {});
    assert.equal(summary.structuredContent.totalCards, 4);
    const activity = await invoke(5, "list_activity", { after: ordered.revision });
    assert.deepEqual(activity.structuredContent.events.map(({ kind, cardId }) => [kind, cardId]), [["lane_split", null], ["lanes_merged", null]]);
    const outside = await invoke(6, "list_lanes", { project: "card-workflow-check" });
    assert.equal(outside.isError, true);
    const saved = await invoke(7, "reorder_lanes", { expectedRevision: split.structuredContent.revision, lane: "Review", beforeLane: "Alpha" });
    assert.deepEqual(saved.structuredContent.lanes, ["Review", "Alpha", "Beta"]);
});

test("structured import, export, and scoped archive preserve external identity and relationship semantics", async () => {
    const source = "portable-project";
    const destination = "portable-copy";
    const params = { project: source };
    const structuredPath = projectPath + "/imports/structured";
    const exportPath = projectPath + "/export";
    const externalPath = projectPath + "/cards/by-external-id";
    for (const slug of [source, destination]) {
        await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug, name: slug } });
    }
    const credential = await call("POST", agentTokensPath, {
        token: owner, status: 201, params, body: { label: "Portable project integration" },
    });
    const scoped = credential.token;
    const rpc = await connectMcp(origin, scoped);
    let nextRpcId = 2;
    const tool = async (name, args = {}) => {
        const result = await rpc({
            id: nextRpcId++, method: "tools/call",
            params: { name, arguments: { project: source, ...args } },
        });
        assert.notEqual(result.isError, true, JSON.stringify(result.content));
        return result.structuredContent;
    };
    const cards = [
        {
            ref: "implement", title: "Implement migration", externalId: "tracker:ABC+1",
            description: "Preserve the existing workflow.\nCheck after import.", tags: ["migration", "release"],
            lane: "Deployment", status: "ready", parentRef: "milestone",
            prerequisites: [{ ref: "review", blocking: false }],
            checklist: [
                { text: "Verify rollout", checked: true },
                { text: "Check staging", checked: true, depth: 1 },
                { text: "Check worker", depth: 2 },
                { text: "Schedule deployment" },
            ],
        },
        { ref: "milestone", title: "Original milestone", status: "accepted" },
        { ref: "review", title: "Review migration", status: "new" },
        { ref: "done", title: "Completed milestone", completed: true, archived: true },
        { ref: "hold", title: "Paused milestone", status: "on_hold" },
        { ref: "running", title: "In progress milestone", status: "in_progress" },
        { ref: "feedback", title: "Feedback milestone", status: "feedback" },
    ];
    const requestId = "structured-test";
    const receipt = await tool("import_structured_cards", { requestId, cards });
    assert.equal(receipt.cardIds.length, cards.length);
    assert.deepEqual(await call("POST", structuredPath, {
        token: scoped, params, body: { requestId, cards: cards.map((card) => ({ ...card, focused: false })) },
    }), receipt);
    await call("POST", structuredPath, {
        token: owner, status: 409, params, body: { requestId, cards: [{ ...cards[0], focused: true }, ...cards.slice(1)] },
    });
    await call("POST", structuredPath, {
        token: scoped, status: 403, params, body: {
            requestId: "structured-focus",
            cards: [{ ref: "focused", title: "Only owner may import a focused card", focused: true }],
        },
    });
    const releaseImport = {
        requestId: "structured-release",
        cards: [
            { ref: "ordinary", title: "Another milestone" },
            { ref: "release", title: "Release milestone", status: "releasing" },
        ],
    };
    await call("POST", structuredPath, { token: scoped, status: 403, params, body: releaseImport });
    const beforeApproval = await call("GET", projectPath + "/board", { token: scoped, params });
    assert.ok(beforeApproval.cards.every(({ title }) => title !== "Another milestone"));
    const releaseReceipt = await call("POST", structuredPath, { token: owner, status: 201, params, body: releaseImport });
    assert.deepEqual(await tool("import_structured_cards", releaseImport), releaseReceipt);
    await call("POST", structuredPath, {
        token: scoped, status: 409, params, body: { requestId, cards: [{ ref: "different", title: "Different payload" }] },
    });
    await call("POST", structuredPath, {
        token: scoped, status: 400, params, body: { requestId: "cyclic", cards: [
            { ref: "first", title: "First", parentRef: "second" },
            { ref: "second", title: "Second", parentRef: "first" },
        ] },
    });
    await call("POST", structuredPath, {
        token: scoped, status: 409, params, body: { requestId: "collision", cards: [
            { ref: "should-not-exist", title: "Must not be partially imported" },
            { ref: "collision", title: "Duplicate external ID", externalId: "tracker:ABC+1" },
        ] },
    });

    const card = await call("GET", externalPath, { token: scoped, params, query: { externalId: "tracker:ABC+1" } });
    const externalId = card.externalId;
    const cardParams = { ...params, id: card.id };
    assert.deepEqual(await tool("get_card_by_external_id", { externalId }), card);
    assert.equal(card.id, receipt.cardIds[0]);
    assert.equal(card.parent.id, receipt.cardIds[1]);
    assert.equal(card.prerequisites[0].blocking, false);
    assert.deepEqual(card.checklist.map(({ depth, checked }) => [depth, checked]), [
        [0, true], [1, true], [2, false], [0, false],
    ]);
    await call("GET", externalPath, { token: scoped, status: 404, params, query: { externalId: "tracker:abc+1" } });
    await call("GET", externalPath, { token: scoped, status: 403, params: { project: destination }, query: { externalId } });
    const started = await tool("start_card", { cardId: card.id, expectedVersion: card.version });
    assert.equal(started.status, "in_progress");
    const switched = await tool("update_card_relationships", {
        cardId: card.id, expectedVersion: started.version, action: "add_prerequisite",
        relatedCardId: receipt.cardIds[2], blocking: true,
    });
    assert.equal(switched.prerequisites[0].blocking, true);
    await call("POST", cardPath + "/move", {
        token: owner, status: 409, params: cardParams, body: { status: "done", expectedVersion: switched.version },
    });
    const advisory = await tool("update_card_relationships", {
        cardId: card.id, expectedVersion: switched.version, action: "add_prerequisite",
        relatedCardId: receipt.cardIds[2], blocking: false,
    });
    await call("POST", commentsPath, {
        token: scoped, status: 201, params: cardParams, body: { body: "Retain this comment in the export.", requestId: "portable-comment" },
    });
    const asked = await call("POST", cardPath + "/attention", {
        token: scoped, params: cardParams, body: { question: "Keep this resolved question?", blocking: false, expectedVersion: advisory.version },
    });
    const answered = await call("POST", cardPath + "/attention/resolve", {
        token: owner, params: cardParams, body: { answer: "Yes, include it.", expectedVersion: asked.version },
    });
    const focused = await call("POST", cardPath + "/details", {
        token: owner, params: cardParams, body: { focused: true, expectedVersion: answered.version },
    });
    const archived = await tool("archive_card", { cardId: card.id, expectedVersion: focused.version });
    assert.equal(archived.status, "in_progress");
    assert.equal(archived.externalId, externalId);
    assert.ok(archived.archivedAt);
    const archive = await tool("list_archived_cards");
    assert.ok(archive.cards.some(({ id }) => id === card.id));
    await call("POST", projectPath + "/cards", {
        token: scoped, status: 409, params, body: { title: "Archived ID still reserved", externalId },
    });

    const exported = await call("GET", exportPath, { token: scoped, params });
    assert.deepEqual(await tool("export_project"), exported);
    assert.equal(exported.formatVersion, 1);
    assert.equal(exported.cards.length, cards.length + releaseImport.cards.length);
    assert.equal(exported.cards.find(({ externalId: id }) => id === externalId).comments[0].body, "Retain this comment in the export.");
    assert.equal(exported.cards.find(({ externalId: id }) => id === externalId).attention[0].answer, "Yes, include it.");
    assert.equal(exported.cards.find(({ externalId: id }) => id === externalId).focused, true);
    assert.ok(exported.activity.some(({ actor, kind }) => actor === "agent" && kind === "archived"));
    assert.ok(!JSON.stringify(exported).includes("Portable project integration"));
    await call("GET", exportPath, { token: scoped, status: 403, params: { project: destination } });

    const copy = await call("POST", structuredPath, {
        token: owner, status: 201, params: { project: destination }, body: { requestId: "from-export", cards: exported.cards },
    });
    assert.equal(copy.cardIds.length, exported.cards.length);
    const copiedBoard = await call("GET", projectPath + "/board", { token: owner, params: { project: destination } });
    assert.ok(copiedBoard.cards.some(({ title, status }) => title === "Feedback milestone" && status === "feedback"));
    assert.ok(copiedBoard.cards.some(({ title, status }) => title === "Release milestone" && status === "releasing"));
    const copied = await call("GET", externalPath, { token: owner, params: { project: destination }, query: { externalId } });
    assert.notEqual(copied.id, card.id);
    assert.equal(copied.status, archived.status);
    assert.equal(copied.focused, true);
    assert.ok(copied.archivedAt);
    assert.equal(copied.prerequisites[0].blocking, false);
    const restored = await tool("restore_card", { cardId: card.id, expectedVersion: archived.version });
    assert.equal(restored.archivedAt, null);
    assert.equal(restored.status, archived.status);
    assert.equal(restored.externalId, externalId);
});

test("MCP can import a structured JSON source larger than the default gateway body limit", async () => {
    const slug = "structured-transport";
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug, name: "Structured transport" } });
    const credential = await call("POST", agentTokensPath, {
        token: owner, status: 201, params: { project: slug }, body: { label: "Structured transport" },
    });
    const rpc = await connectMcp(origin, credential.token);
    const cards = Array.from({ length: 28 }, (_, i) => ({
        ref: `card-${i}`, title: `Imported card ${i}`, description: "x".repeat(4_000),
    }));
    const result = await rpc({
        id: 2, method: "tools/call", params: {
            name: "import_structured_cards", arguments: { project: slug, requestId: "large-structured-source", source: JSON.stringify({ cards }) },
        },
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    assert.equal(result.structuredContent.cardIds.length, cards.length);
});

test("MCP Events discover, poll and resume actionable transitions in project order", async () => {
    const scope = { project: "event-delivery" };
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug: scope.project, name: "Event delivery" } });
    const { token } = await call("POST", agentTokensPath, { token: owner, params: scope, status: 201, body: { label: "Delivery checks" } });
    const rpc = (method, params) => eventRequest(origin, token, method, params);
    const discover = await rpc("server/discover");
    assert.ok(discover.result?.capabilities.extensions["io.modelcontextprotocol/events"], JSON.stringify(discover));
    const catalog = await rpc("events/list");
    const names = ["attention.resolved", "board.changed", "card.ready", "card.status_changed", "card.unblocked", "comment.added"];
    assert.deepEqual(catalog.result.events.map(event => event.name).sort(), names);
    for (const event of catalog.result.events) assert.deepEqual(event.delivery.sort(), ["poll", "push"]);
    const poll = async (name, cursor, options = {}, filters = {}) => {
        const result = await rpc("events/poll", { name, arguments: { ...scope, ...filters }, ...(cursor ? { cursor } : {}), ...options });
        assert.ok(result.result, JSON.stringify(result));
        return result.result;
    };
    const cursors = {};
    for (const name of names) {
        const start = await poll(name);
        assert.deepEqual(start.events, []);
        assert.ok(start.cursor);
        cursors[name] = start.cursor;
    }
    const changes = projectPath + "/changes";
    assert.deepEqual(await call("GET", changes, { token, params: scope }), { cursor: "0", events: [], hasMore: false });
    await call("GET", changes, { token: agent, params: scope, status: 403 });
    await call("GET", changes, { token, params: scope, query: { after: "bad" }, status: 400 });
    const outside = await rpc("events/poll", { name: "card.ready", arguments: { project } });
    assert.ok(outside.error);
    const invalid = await rpc("events/poll", { name: "card.ready", arguments: scope, cursor: cursors["board.changed"] });
    assert.equal(invalid.error.code, -32602);
    const cards = [
        { ref: "one", title: "First gate" }, { ref: "two", title: "Second gate" },
        { ref: "task", title: "Ship when clear", status: "ready", prerequisites: [{ ref: "one" }, { ref: "two" }] },
        { ref: "independent", title: "Independent check", status: "ready", prerequisites: [{ ref: "one", blocking: false }] },
        { ref: "archive", title: "Archived work", status: "ready", archived: true },
    ];
    const { cardIds: [first, second, task, independent] } = await call("POST", projectPath + "/imports/structured", {
        token: owner, params: scope, status: 201, body: { requestId: "event-import", cards },
    });
    const write = (id, path, expectedVersion, body, actor = owner) => call("POST", cardPath + path, {
        token: actor, params: { ...scope, id }, body: { expectedVersion, ...body },
    });
    const ready = () => poll("card.ready", cursors["card.ready"]);
    assert.deepEqual((await ready()).events.map(e => e.data.cardId), [independent]);
    await write(task, "/attention", 1, { question: "Private question", blocking: true }, token);
    await write(first, "/move", 1, { status: "done" });
    await write(task, "/attention/resolve", 2, { answer: "Private answer" });
    assert.deepEqual((await poll("card.unblocked", cursors["card.unblocked"])).events, []);
    await write(second, "/move", 1, { status: "done" });
    await write(task, "/reorder", 3, {});
    assert.deepEqual((await ready()).events.map(e => e.data.cardId), [independent, task]);
    const resumed = await poll("card.ready", cursors["card.ready"], { maxEvents: 1 });
    assert.equal(resumed.hasMore, true);
    assert.deepEqual((await poll("card.ready", resumed.cursor)).events.map(e => e.data.cardId), [task]);
    assert.deepEqual((await poll("card.status_changed", cursors["card.status_changed"])).events.map(e => e.data.cardId), [first, second]);
    assert.deepEqual((await poll("attention.resolved", cursors["attention.resolved"])).events.map(e => e.data.cardId), [task]);
    assert.deepEqual((await poll("card.unblocked", cursors["card.unblocked"])).events.map(e => e.data.cardId), [task]);
    const all = await poll("board.changed", cursors["board.changed"]);
    assert.doesNotMatch(JSON.stringify(all), /Private|First gate|Independent check/);
    const page = await call("GET", changes, { token, params: scope, query: { after: "0", limit: 2 } });
    assert.equal(page.hasMore, true);
    const rest = await call("GET", changes, { token, params: scope, query: { after: page.cursor } });
    assert.deepEqual([...page.events, ...rest.events].map(e => e.id), all.events.map(e => e.eventId));
    assert.deepEqual((await poll("board.changed", all.cursor)).events, []);

    const watch = { cardId: independent, actor: "owner" };
    const baseline = await poll("card.ready", undefined, {}, watch);
    await write(independent, "/attention", 1, { question: "Optional feedback?", blocking: false }, token);
    await write(independent, "/attention/resolve", 2, { answer: "Looks fine" });
    assert.deepEqual((await poll("card.ready", baseline.cursor, {}, watch)).events, []);
    const link = { action: "add_prerequisite", relatedCardId: task };
    await write(independent, "/relationships", 3, { ...link, blocking: true });
    await write(independent, "/relationships", 4, { ...link, blocking: false });
    await write(independent, "/archive", 5, {});
    await write(independent, "/restore", 6, {});
    const relisted = await poll("card.ready", baseline.cursor, {}, watch);
    assert.deepEqual(relisted.events.map(event => event.data.kind), ["unblocked", "ready"]);
    assert.equal((await rpc("events/poll", { name: "card.ready", arguments: scope, cursor: relisted.cursor })).error.code, -32602);
});

test("MCP Events push resumes Ready notifications without replaying the last delivery", async t => {
    const scope = { project };
    const { token } = await call("POST", agentTokensPath, {
        token: owner, status: 201, params: scope, body: { label: "Ready notification delivery" },
    });
    const { id } = await call("POST", projectPath + "/cards", {
        token: owner, params: scope, status: 201, body: { title: "Ready notification target" },
    });
    const arguments_ = { project, actor: "owner", cardId: id };
    const open = async cursor => {
        const controller = new AbortController();
        t.after(() => controller.abort());
        const next = await eventRequest(origin, token, "events/stream", {
            name: "card.ready", arguments: arguments_, cursor,
        }, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
        assert.equal(typeof next, "function", JSON.stringify(next));
        assert.equal((await next()).method, "notifications/events/active");
        return { next, controller };
    };
    const move = (status, expectedVersion) => call("POST", cardPath + "/move", {
        token: owner, params: { project, id }, body: { status, expectedVersion },
    });

    const first = await open();
    const accepted = await move("accepted", 1);
    const ready = await move("ready", accepted.version);
    const delivery = await first.next();
    assert.equal(delivery.method, "notifications/events/event");
    assert.equal(delivery.params.data.cardId, id);
    assert.equal(delivery.params.data.actor, "owner");
    first.controller.abort();

    const working = await move("in_progress", ready.version);
    await move("ready", working.version);
    const resumed = await open(delivery.params.cursor);
    const replay = await resumed.next();
    assert.equal(replay.method, "notifications/events/event");
    assert.equal(replay.params.data.cardId, id);
    assert.notEqual(replay.params.eventId, delivery.params.eventId);
    const caughtUp = await eventRequest(origin, token, "events/poll", {
        name: "card.ready", arguments: arguments_, cursor: replay.params.cursor,
    });
    assert.deepEqual(caughtUp.result.events, []);
});

test("MCP Events push filters comments, reconnects and terminates on revocation", async t => {
    const scope = { project };
    const { credential, token } = await call("POST", agentTokensPath, {
        token: owner, status: 201, params: scope, body: { label: "Live delivery" },
    });
    const { id } = await call("POST", projectPath + "/cards", {
        token, params: scope, status: 201, body: { title: "Push notification target" },
    });
    const params = { name: "comment.added", arguments: { project, actor: "owner", cardId: id } };
    const open = async cursor => {
        const controller = new AbortController();
        t.after(() => controller.abort());
        const next = await eventRequest(origin, token, "events/stream", { ...params, cursor },
            AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
        assert.equal(typeof next, "function", JSON.stringify(next));
        const active = await next();
        assert.equal(active.method, "notifications/events/active", JSON.stringify(active));
        return { next, controller };
    };
    const first = await open();
    const comment = (author, requestId, status) => call("POST", commentsPath, {
        token: author, status, params: { project, id }, body: { requestId, body: "Do not send comment text" },
    });
    await comment(agent, "ignored", 201);
    await comment(owner, "original", 201);
    const event = await first.next();
    assert.equal(event.method, "notifications/events/event");
    assert.equal(event.params.data.actor, "owner");
    assert.equal(event.params.data.cardId, id);
    assert.doesNotMatch(JSON.stringify(event), /Do not send/);
    first.controller.abort();
    await comment(owner, "original", 200);
    await comment(owner, "offline", 201);
    const resumed = await open(event.params.cursor);
    const replay = await resumed.next();
    assert.equal(replay.method, "notifications/events/event");
    assert.notEqual(replay.params.eventId, event.params.eventId);
    await call("POST", revokeTokenPath, { token: owner, params: { project, id: credential.id } });
    const end = await resumed.next();
    assert.equal(end.method, "notifications/events/terminated", JSON.stringify(end));
});

test("card status history preserves chronological visits and scope through archive and restore", async () => {
    const historyPath = cardPath + "/status-history";
    const { cardIds: [id] } = await call("POST", projectPath + "/imports/structured", {
        token: owner, params: { project }, status: 201,
        body: { requestId: "status-history", cards: [{ ref: "timeline", title: "Status history", status: "ready" }] },
    });
    const params = { project, id };
    const initial = await call("GET", cardPath, { token: owner, params });
    const write = (route, card, fields = {}) => call("POST", cardPath + route, {
        token: owner, params, body: { expectedVersion: card.version, ...fields },
    });
    const started = await write("/move", initial, { status: "in_progress" });
    const reordered = await write("/reorder", started);
    const held = await write("/move", reordered, { status: "on_hold" });
    const readyAgain = await write("/move", held, { status: "ready" });
    const cards = [initial, started, held, readyAgain];
    const visits = cards.map(({ status, statusSince }, index) => ({
        status, startedAt: statusSince, endedAt: cards[index + 1]?.statusSince ?? null,
    }));
    assert.deepEqual(await call("GET", historyPath, { token: owner, params }), { visits });
    assert.deepEqual(await call("GET", historyPath, { token: agent, params }), { visits });

    const archived = await write("/archive", readyAgain);
    assert.deepEqual(await call("GET", historyPath, { token: agent, params }), {
        visits: [...visits.slice(0, -1), { ...visits.at(-1), endedAt: archived.archivedAt }],
    });
    await write("/restore", archived);
    assert.deepEqual(await call("GET", historyPath, { token: owner, params }), { visits });

    await call("GET", historyPath, { params, status: 401 });
    const otherProject = "status-history-other";
    await call("POST", "/api/v1/projects", { token: owner, status: 201, body: { slug: otherProject, name: "Other project" } });
    const otherParams = { project: otherProject, id };
    await call("GET", historyPath, { token: agent, params: otherParams, status: 403 });
    await call("GET", historyPath, { token: owner, params: otherParams, status: 404 });
});

test("card ID representation agrees across HTTP, MCP and their advertised schemas", async () => {
    const card = await call("POST", projectPath + "/cards", {
        token: owner, params: { project }, status: 201, body: { title: "Check canonical card IDs" },
    });
    const rpc = await connectMcp(origin, agent);
    const { tools } = await rpc({ id: 2, method: "tools/list" });
    const getCard = tools.find(tool => tool.name === "get_card");
    const httpCardId = contract.components.parameters.Card.schema;
    const mcpCardId = getCard.inputSchema.properties.cardId;
    assert.equal(mcpCardId.pattern, httpCardId.pattern);
    assert.equal(mcpCardId.format, httpCardId.format);

    let messageId = 3;
    const readMcp = cardId => rpc({
        id: messageId++, method: "tools/call",
        params: { name: "get_card", arguments: { project, cardId } },
    });
    const maxId = "9223372036854775807";
    for (const id of [card.id, "9007199254740993", maxId]) {
        assert.ok(validator.validate(httpCardId, id), validator.errorsText());
        assert.ok(validator.validate(mcpCardId, id), validator.errorsText());
    }

    const found = await call("GET", cardPath, { token: agent, params: { project, id: card.id } });
    const foundMcp = (await readMcp(card.id)).structuredContent;
    assert.ok(validator.validate(contract.components.schemas.Card, foundMcp), validator.errorsText());
    assert.deepEqual(foundMcp, found);
    const missing = await call("GET", cardPath, { token: agent, params: { project, id: maxId }, status: 404 });
    const missingMcp = await readMcp(maxId);
    assert.equal(missingMcp.isError, true);
    assert.ok(missingMcp.content[0].text.includes(missing.detail));

    const invalid = [
        ["0", 400], ["01", 400], ["+1", 400], ["card-one", 400],
        ["9223372036854775808", 400], ["10000000000000000000", 400],
        ["123\n", 404], // The HTTP router rejects encoded control characters before dispatch.
    ];
    for (const [id, status] of invalid) {
        assert.equal(validator.validate(httpCardId, id), false, JSON.stringify(id));
        assert.equal(validator.validate(mcpCardId, id), false, JSON.stringify(id));
        await call("GET", cardPath, { token: agent, params: { project, id }, status });
        const rejected = await readMcp(id);
        assert.equal(rejected.isError, true);
        assert.match(rejected.content[0].text, /cardId/);
    }

    const writeUrl = `${origin}/api/v1/projects/${project}/cards/${card.id}`;
    for (const [action, fields] of [["move", { status: "new" }], ["reorder", {}]]) {
        const response = await fetch(`${writeUrl}/${action}`, {
            method: "POST",
            headers: { Authorization: "Bearer " + owner, "Content-Type": "application/json" },
            body: JSON.stringify({ ...fields, expectedVersion: card.version, beforeCardId: "0" + card.id }),
            signal: AbortSignal.timeout(10_000),
        });
        const result = await validateResponse(response, contract.paths[cardPath + "/" + action].post, 400, action);
        assert.match(result.detail, /beforeCardId/);
    }
});

test("HTTP and MCP measure Unicode card titles and lane names in code points", async () => {
    const title = "😀".repeat(200);
    const lane = "🧭".repeat(80);
    const cardsPath = projectPath + "/cards";
    const httpCard = await call("POST", cardsPath, {
        token: agent, params: { project }, status: 201, body: { title, lane },
    });
    const rpc = await connectMcp(origin, agent);
    let messageId = 2;
    const createMcp = input => rpc({
        id: messageId++, method: "tools/call",
        params: { name: "create_card", arguments: { project, ...input } },
    });
    const response = await createMcp({ title, lane });
    assert.notEqual(response.isError, true, JSON.stringify(response));
    for (const card of [httpCard, response.structuredContent]) {
        assert.equal(card.title, title);
        assert.equal(card.lane, lane);
    }

    const schema = contract.paths[cardsPath].post.requestBody.content["application/json"].schema;
    for (const input of [{ title: title + "😀", lane }, { title, lane: lane + "🧭" }]) {
        assert.equal(validator.validate(schema, input), false);
        const rejected = await fetch(`${origin}/api/v1/projects/${project}/cards`, {
            method: "POST",
            headers: { Authorization: "Bearer " + agent, "Content-Type": "application/json" },
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(10_000),
        });
        await validateResponse(rejected, contract.paths[cardsPath].post, 400, "createCard");
        assert.equal((await createMcp(input)).isError, true);
    }
});

test("browser-session responses match the declared content types and parser errors", async () => {
    const request = async (method, status, { body, contentType = "application/json", sendOrigin = true } = {}) => {
        const response = await fetch(origin + browserSessionPath, {
            method,
            headers: {
                ...(sendOrigin ? { Origin: origin } : {}),
                ...(body === undefined ? {} : { "Content-Type": contentType }),
                "Sec-Fetch-Site": "same-origin",
                "X-Nagare-Browser": "a".repeat(64),
            },
            body,
            signal: AbortSignal.timeout(10_000),
        });
        assert.equal(response.headers.get("cache-control"), "no-store");
        await validateResponse(response, contract.paths[browserSessionPath][method.toLowerCase()], status, method + " browser session", true);
        return response;
    };

    await request("GET", 401);
    await request("POST", 403, { sendOrigin: false, body: "{}" });
    await request("POST", 400, { body: "{" });
    await request("POST", 413, { body: JSON.stringify({ ticket: "a".repeat(5 * 1_024 * 1_024) }) });
    await request("POST", 415, { body: "{}", contentType: "application/json; charset=iso-8859-1" });
    const revoked = await request("DELETE", 204);
    assert.match(revoked.headers.get("set-cookie") ?? "", /^nagare_browser_8080=;/);
});
