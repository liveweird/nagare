import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const state = process.argv[2];
assert.ok(state === "ready" || state === "unavailable", "Pass ready or unavailable");

for (const origin of ["http://api:8080", "http://127.0.0.1:8080"]) {
    const url = new URL("/healthz", origin);
    async function check() {
        return fetch(url, { signal: AbortSignal.timeout(4_000) });
    }

    let response = await check();
    if (state === "ready") {
        const deadline = Date.now() + 10_000;
        // Give the API a chance to replace idle connections left over from before the restart.
        while (response.status === 503 && Date.now() < deadline) {
            await response.body?.cancel();
            await delay(250);
            response = await check();
        }
        assert.equal(response.status, 200, `${url} did not recover`);
        assert.deepEqual(await response.json(), { status: "ok" });
    } else {
        assert.equal(response.status, 503, `${url} reported ready without PostgreSQL`);
        assert.match(response.headers.get("content-type") ?? "", /^application\/problem\+json\b/);
        const { type, ...problem } = await response.json();
        assert.ok(type === undefined || type === "about:blank");
        assert.deepEqual(problem, {
            title: "Service Unavailable",
            status: 503,
            detail: "The Nagare API is not ready",
        });
    }
    assert.equal(response.headers.get("cache-control"), "no-store");
}

console.log(`Readiness is ${state} through the API and gateway.`);
