import assert from "node:assert/strict";

const origin = "http://127.0.0.1:8080/api/v1/projects/migration-fixture";
const authorization = "Bearer " + process.env.NAGARE_OWNER_TOKEN;

async function request(path, body) {
    const response = await fetch(origin + path, {
        headers: body === undefined ? { authorization } : { authorization, "Content-Type": "application/json" },
        method: body === undefined ? "GET" : "POST",
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 200, path);
    return response.json();
}

const { cards, lanes } = await request("/board");
assert.deepEqual(lanes, ["Delivery", "Planning"]);
assert.deepEqual(cards.map(({ id }) => id).sort(), ["1", "2"]);
assert.ok(cards.every(({ focused }) => focused === false), "Existing cards should default to unfocused");

const task = cards.find(({ id }) => id === "2");
assert.equal(task.title, "Verify the upgrade");
assert.equal(task.description, "Check the migrated board.");
assert.deepEqual(task.tags, ["database", "verification"]);
assert.equal(task.externalId, "fixture:upgrade-2");
assert.equal(task.status, "in_progress");
assert.equal(task.rank, 20);
assert.equal(task.version, 7);
assert.equal(task.parent?.id, "1");
assert.deepEqual(task.prerequisites.map(({ id, archived, blocking }) => ({ id, archived, blocking })), [
    { id: "3", archived: true, blocking: true },
]);
assert.deepEqual(task.checklist.map(({ text, checked }) => ({ text, checked })), [
    { text: "Compare the recovered board", checked: true },
]);
assert.equal(task.agentRun?.state, "finished");
assert.deepEqual(task.agentUsageByClient.map(({ client, model, inputTokens, outputTokens }) => ({
    client, model, inputTokens, outputTokens,
})), [{ client: "codex", model: null, inputTokens: 120, outputTokens: 25 }]);

const { comments } = await request("/cards/2/comments");
assert.deepEqual(comments.map(({ author, body }) => ({ author, body })), [
    { author: "owner", body: "Preserve the verification history." },
]);
assert.deepEqual((await request("/cards/2/status-history")).visits, [
    { status: "ready", startedAt: "2026-12-29T12:00:00.000Z", endedAt: "2026-12-29T13:00:00.000Z" },
    { status: "in_progress", startedAt: "2026-12-29T13:00:00.000Z", endedAt: null },
]);
const { events } = await request("/activity");
const historicalAgentMove = events.find(({ cardId, kind, actor }) => cardId === "2" && kind === "moved" && actor === "agent");
assert.equal(historicalAgentMove?.agentTokenId, null);

const { cards: archived } = await request("/archive");
assert.deepEqual(archived.map(({ id, archivedAt, focused }) => ({ id, archivedAt, focused })), [
    { id: "3", archivedAt: "2026-12-28T14:00:00.000Z", focused: false },
]);

const updated = await request("/cards/2/details", { focused: true, expectedVersion: task.version });
assert.equal(updated.focused, true);
assert.equal(updated.version, 8);
assert.equal(updated.status, task.status);
assert.equal(updated.rank, task.rank);

console.log("Populated schema revision 11 upgraded with cards, history, relationships, and run usage intact.");
