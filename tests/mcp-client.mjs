import assert from "node:assert/strict";

export async function connectMcp(origin, token) {
    let protocol = "2025-11-25";
    let session;
    async function rpc(message) {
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
    return rpc;
}
