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

// Events use the per-request capabilities of the 2026-07-28 protocol.
// Keep the older initialize-based client above to exercise both revisions.
export async function eventRequest(origin, token, method, params = {}, signal) {
    const protocol = "2026-07-28";
    const response = await fetch(origin + "/mcp", {
        method: "POST",
        headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": protocol,
            "Mcp-Method": method,
            ...(params.name ? { "Mcp-Name": params.name } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
            "io.modelcontextprotocol/protocolVersion": protocol,
            "io.modelcontextprotocol/clientInfo": { name: "nagare-events-test", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/events": {} } },
        } } }),
        signal: signal ?? AbortSignal.timeout(10_000),
    });
    if (method === "events/stream" && response.headers.get("content-type")?.startsWith("text/event-stream")) {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        return async () => {
            for (;;) {
                const end = buffer.indexOf("\n\n");
                if (end === -1) {
                    const { value, done } = await reader.read();
                    assert.equal(done, false, "Unexpected end of MCP event stream");
                    buffer = (buffer + value).replaceAll("\r\n", "\n");
                    continue;
                }
                const frame = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                const data = frame.split("\n").find(line => line.startsWith("data:"));
                if (data) return JSON.parse(data.slice(5));
            }
        };
    }
    const body = await response.text();
    const json = response.headers.get("content-type")?.startsWith("text/event-stream")
        ? body.split("\n").find(line => line.startsWith("data:")).slice(5) : body;
    const message = JSON.parse(json);
    if (!message.error) assert.equal(response.status, 200, body);
    return message;
}
