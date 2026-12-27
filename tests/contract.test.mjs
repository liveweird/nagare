import assert from "node:assert/strict";
import test from "node:test";
import SwaggerParser from "@apidevtools/swagger-parser";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const origin = "http://127.0.0.1:8080";
const owner = process.env.NAGARE_OWNER_TOKEN;
const agent = process.env.NAGARE_AGENT_TOKEN;
const project = process.env.NAGARE_AGENT_PROJECT;
const projectPath = "/api/v1/projects/{project}";
const cardPath = projectPath + "/cards/{id}";

const contract = await SwaggerParser.validate("/app/openapi/nagare.yaml");
const validator = new Ajv2020({ allErrors: true });
addFormats(validator);

async function call(method, route, { token, status = 200, params = {}, body } = {}) {
    const path = route.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(params[key]));
    const headers = token ? { Authorization: "Bearer " + token } : {};
    const operation = contract.paths[route][method.toLowerCase()];

    if (body !== undefined) {
        const input = operation.requestBody.content["application/json"].schema;
        assert.ok(validator.validate(input, body), validator.errorsText());
        headers["Content-Type"] = "application/json";
    }

    const response = await fetch(origin + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text();
    assert.equal(response.status, status, method + " " + path + " returned " + text);
    const mediaType = status < 400 ? "application/json" : "application/problem+json";
    assert.equal(response.headers.get("content-type")?.split(";")[0], mediaType);
    const data = JSON.parse(text);
    const described = operation.responses[status] ?? operation.responses.default;
    assert.ok(validator.validate(described.content[mediaType].schema, data), validator.errorsText() + " for " + text);
    return data;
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

    const questioned = await call("POST", cardPath + "/attention", {
        token: agent,
        params: cardParams,
        body: { question: "Include the migration in this release?", blocking: true, expectedVersion: running.version },
    });
    assert.equal(questioned.status, "in_progress");
    assert.equal(questioned.attention.requestedBy, "agent");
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
});

test("MCP agent discovers tools and creates a card visible in the board API", async () => {
    let protocol = "2025-11-25";
    let session;
    async function rpc(message, token = agent) {
        const response = await fetch(origin + "/mcp", {
            method: "POST",
            headers: {
                Authorization: "Bearer " + token,
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                "MCP-Protocol-Version": protocol,
                ...(session ? { "Mcp-Session-Id": session } : {}),
            },
            body: JSON.stringify({ jsonrpc: "2.0", ...message }),
            signal: AbortSignal.timeout(10_000),
        });
        if (message.id === undefined) {
            assert.equal(response.status, 202);
            return;
        }
        const body = await response.text();
        assert.equal(response.status, 200, body);
        session ??= response.headers.get("mcp-session-id");
        const messageData = response.headers.get("content-type")?.includes("text/event-stream")
            ? body.split("\n").find((line) => line.startsWith("data:")).slice(5).trim()
            : body;
        const data = JSON.parse(messageData);
        assert.equal(data.id, message.id);
        assert.equal(data.error, undefined, messageData);
        return data.result;
    }

    const init = await rpc({
        id: 1,
        method: "initialize",
        params: { protocolVersion: protocol, capabilities: {}, clientInfo: { name: "nagare-check", version: "0.1" } },
    });
    protocol = init.protocolVersion;
    await rpc({ method: "notifications/initialized" });
    const list = await rpc({ id: 2, method: "tools/list" });
    assert.ok(list.tools.some((tool) => tool.name === "create_card"));
    const created = await rpc({
        id: 3,
        method: "tools/call",
        params: { name: "create_card", arguments: { project, title: "Card registered over MCP" } },
    });
    assert.notEqual(created.isError, true, JSON.stringify(created));
    const { cards } = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const card = cards.find((item) => item.title === "Card registered over MCP");
    assert.ok(card);
    const question = "Which project should own this?";
    const attention = await rpc({
        id: 4,
        method: "tools/call",
        params: {
            name: "request_attention",
            arguments: { project, cardId: card.id, question, blocking: false, expectedVersion: card.version },
        },
    });
    assert.notEqual(attention.isError, true, JSON.stringify(attention));
    const attentionParams = { project, id: card.id };
    const { cards: withQuestion } = await call("GET", projectPath + "/board", { token: owner, params: { project } });
    const questioned = withQuestion.find((item) => item.id === card.id);
    assert.equal(questioned.attention.question, question);
    const answer = "Keep it in this project.";
    await call("POST", cardPath + "/attention/resolve", {
        token: owner, params: attentionParams, body: { answer, expectedVersion: questioned.version },
    });
    const listed = await rpc({
        id: 5,
        method: "tools/call",
        params: { name: "list_cards", arguments: { project } },
    });
    assert.notEqual(listed.isError, true, JSON.stringify(listed));
    assert.equal(listed.structuredContent.cards.find((item) => item.id === card.id).lastAnswer, answer);
});

test("gateway rejects a browser request from another origin", async () => {
    const response = await fetch(origin + "/api/v1/projects", {
        headers: { Origin: "https://example.invalid", Authorization: "Bearer " + owner },
    });
    assert.equal(response.status, 403);
});
