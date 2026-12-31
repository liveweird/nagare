import assert from "node:assert/strict";

const project = process.env.NAGARE_AGENT_PROJECT;
const response = await fetch("http://127.0.0.1:8080/api/v1/projects/" + project + "/board", {
    headers: { Authorization: "Bearer " + process.env.NAGARE_OWNER_TOKEN },
    signal: AbortSignal.timeout(10_000),
});
assert.equal(response.status, 200);
const { cards } = await response.json();
assert.equal(cards.find((card) => card.title === "Focus persists after recreation")?.focused, true);
const handoff = cards.find((card) => card.title === "Verify the release handoff");
assert.equal(handoff?.lastAnswer, "Include the migration.");
assert.equal(handoff?.status, "in_progress");
assert.equal(handoff?.description, "Review the migration checklist.\nKeep this answer with the card.");
assert.deepEqual(handoff?.tags, ["database", "release"]);
const discussion = cards.find((card) => card.title === "Follow the release discussion");
assert.equal(discussion?.commentCount, 51);
const related = cards.find((card) => card.title === "Run verification checklist");
assert.equal(related?.parent?.title, "Plan the verification release");
assert.equal(related?.prerequisites[0]?.title, "Prepare verification inputs");
assert.deepEqual(related?.checklist.map(({ text, checked }) => ({ text, checked })), [
    { text: "Verify the output", checked: true },
]);
const tracked = cards.find((card) => card.title === "Track agent usage across runs");
assert.equal(tracked?.agentRun?.state, "finished");
assert.deepEqual(tracked.agentUsage.map(({ model, inputTokens, outputTokens }) => ({ model, inputTokens, outputTokens })), [
    { model: "claude-example", inputTokens: 177, outputTokens: 40 },
    { model: null, inputTokens: 83, outputTokens: 14 },
]);
assert.deepEqual(tracked.agentUsageByClient.map(({ client, model, inputTokens, outputTokens }) => ({ client, model, inputTokens, outputTokens })), [
    { client: "claude_code", model: "claude-example", inputTokens: 152, outputTokens: 33 },
    { client: "codex", model: "claude-example", inputTokens: 25, outputTokens: 7 },
    { client: "codex", model: null, inputTokens: 75, outputTokens: 11 },
    { client: "other", model: null, inputTokens: 8, outputTokens: 3 },
]);
const comments = await fetch(`http://127.0.0.1:8080/api/v1/projects/${project}/cards/${discussion.id}/comments`, {
    headers: { Authorization: "Bearer " + process.env.NAGARE_OWNER_TOKEN },
    signal: AbortSignal.timeout(10_000),
});
assert.equal(comments.status, 200);
assert.equal((await comments.json()).comments[0].body, "Release follow-up 49");
const archivedTitle = "Archive persists after recreation";
assert.ok(!cards.some((card) => card.title === archivedTitle));
const archivedResponse = await fetch(`http://127.0.0.1:8080/api/v1/projects/${project}/archive`, {
    headers: { Authorization: "Bearer " + process.env.NAGARE_OWNER_TOKEN },
    signal: AbortSignal.timeout(10_000),
});
assert.equal(archivedResponse.status, 200);
const archivedBoard = await archivedResponse.json();
const archived = archivedBoard.cards.find((card) => card.title === archivedTitle);
assert.ok(archived?.archivedAt);
assert.equal(archived.status, "done");
assert.equal(archived.commentCount, 1);
assert.equal(archived.lastAnswer, "Yes, the work is complete.");

const importProject = "http://127.0.0.1:8080/api/v1/projects/markdown-pilot-check";
const importHeaders = { Authorization: "Bearer " + process.env.NAGARE_OWNER_TOKEN };
const importTitle = "Verify the import receipt after restart";
const beforeRetryResponse = await fetch(importProject + "/board", { headers: importHeaders, signal: AbortSignal.timeout(10_000) });
assert.equal(beforeRetryResponse.status, 200);
const beforeRetry = await beforeRetryResponse.json();
const original = beforeRetry.cards.find((card) => card.title === importTitle);
assert.ok(original);
const receipt = await fetch(importProject + "/imports/markdown", {
    method: "POST",
    headers: { ...importHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({
        source: "# Migration\n- [ ] Verify the import receipt after restart",
        expectedCandidates: [{ line: 2, title: importTitle, lane: "Migration" }],
        requestId: "persistence-receipt",
    }),
    signal: AbortSignal.timeout(10_000),
});
assert.equal(receipt.status, 200);
assert.deepEqual((await receipt.json()).cardIds, [original.id]);
const afterRetryResponse = await fetch(importProject + "/board", { headers: importHeaders, signal: AbortSignal.timeout(10_000) });
assert.equal(afterRetryResponse.status, 200);
assert.deepEqual(await afterRetryResponse.json(), beforeRetry);

const tokens = await fetch("http://127.0.0.1:8080/api/v1/projects/token-first-project/agent-tokens", {
    headers: importHeaders,
    signal: AbortSignal.timeout(10_000),
});
assert.equal(tokens.status, 200);
const credentials = (await tokens.json()).tokens;
assert.ok(credentials.find((entry) => entry.label === "First coding agent")?.revokedAt);
assert.equal(credentials.find((entry) => entry.label === "Spare coding agent")?.revokedAt, null);
assert.ok(credentials.every((entry) => !Object.hasOwn(entry, "token")));

const ordered = await fetch("http://127.0.0.1:8080/api/v1/projects/lane-workflow-check/board", {
    headers: importHeaders,
    signal: AbortSignal.timeout(10_000),
});
assert.equal(ordered.status, 200);
assert.deepEqual((await ordered.json()).lanes, ["Review", "Alpha", "Beta"]);
const changes = await fetch("http://127.0.0.1:8080/api/v1/projects/event-delivery/changes?after=0", {
    headers: importHeaders,
    signal: AbortSignal.timeout(10_000),
});
assert.equal(changes.status, 200);
const { events } = await changes.json();
assert.ok(events.some(event => event.kind === "ready"));
assert.ok(events.some(event => event.kind === "unblocked" && event.status === "ready"));

const reviewBoard = await fetch("http://127.0.0.1:8080/api/v1/projects/feedback-archive-check/board", {
    headers: importHeaders,
    signal: AbortSignal.timeout(10_000),
});
assert.equal(reviewBoard.status, 200);
const waitingForOwner = (await reviewBoard.json()).cards.find((card) => card.title === "Await an owner cancellation decision");
assert.equal(waitingForOwner?.status, "feedback");

const handoffProject = "http://127.0.0.1:8080/api/v1/projects/agent-status-check";
const releaseBoard = await fetch(handoffProject + "/board", { headers: importHeaders, signal: AbortSignal.timeout(10_000) });
assert.equal(releaseBoard.status, 200);
const shipped = (await releaseBoard.json()).cards.find((card) => card.title === "Ship the update");
assert.equal(shipped?.status, "done");
const reviewComments = await fetch(handoffProject + "/cards/" + shipped.id + "/comments", {
    headers: importHeaders,
    signal: AbortSignal.timeout(10_000),
});
assert.equal(reviewComments.status, 200);
assert.deepEqual((await reviewComments.json()).comments.map(({ body, author }) => ({ body, author })), [
    { body: "Cover the rollback path before releasing.", author: "owner" },
]);
console.log("Project events, cards, relationships, checklists, attention history, feedback, comments, import receipts, agent credential metadata, and lane order survived recreating the containers.");
