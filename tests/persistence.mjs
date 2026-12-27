import assert from "node:assert/strict";

const project = process.env.NAGARE_AGENT_PROJECT;
const response = await fetch("http://127.0.0.1:8080/api/v1/projects/" + project + "/board", {
    headers: { Authorization: "Bearer " + process.env.NAGARE_OWNER_TOKEN },
    signal: AbortSignal.timeout(10_000),
});
assert.equal(response.status, 200);
const { cards } = await response.json();
const handoff = cards.find((card) => card.title === "Verify the release handoff");
assert.equal(handoff?.lastAnswer, "Include the migration.");
assert.equal(handoff?.status, "in_progress");
console.log("Card and answer survived recreating the application and database containers.");
