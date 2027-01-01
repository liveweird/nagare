import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NagareApi } from "./api";
import { mergeExistingCard, mergeLocalCard, orderedBoardLanes, reconcileBoard } from "./boardSnapshot";
import { compactAge } from "./time";
import { activityKindLabel } from "./ProjectTools";
import type { Card } from "./types";

const card: Card = {
  id: "c1", title: "Ship it", lane: "Milestone 1", status: "ready", rank: 10, version: 3,
  description: "Release the current build.", tags: ["release"], attention: null, commentCount: 2,
};

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

describe("NagareApi", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends optimistic version and optional rank target when moving a card", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...card, status: "in_progress", version: 4 }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await new NagareApi("owner-secret").moveCard("aleph", card, "in_progress", "c2");
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/c1/move", expect.objectContaining({
      method: "POST",
      credentials: "omit",
      body: JSON.stringify({ status: "in_progress", expectedVersion: 3, beforeCardId: "c2" }),
      headers: expect.objectContaining({ Authorization: "Bearer owner-secret" }),
    }));
  });

  it("surfaces problem detail errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ type: "urn:nagare:problem:stale-card", detail: "This card changed" }), { status: 409 })));
    await expect(new NagareApi("owner-secret").moveCard("aleph", card, "done")).rejects.toEqual(new ApiError("This card changed", 409, "urn:nagare:problem:stale-card"));
  });

  it("replaces card details against the editor's original version", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...card, version: 4, description: "Updated", tags: ["release", "urgent"] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetch);

    await new NagareApi("owner-secret").updateCardDetails("aleph", card.id, {
      description: "Updated",
      tags: ["release", "urgent"],
      expectedVersion: 3,
    });

    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/c1/details", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ description: "Updated", tags: ["release", "urgent"], expectedVersion: 3 }),
    }));
  });

  it("sends merge and split versions with optional card content", async () => {
    const source = { ...card, id: "c2", version: 8 };
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ card: { ...card, version: 4 }, source: { ...source, archivedAt: "2026-12-28T08:00:00Z" } }))
      .mockResolvedValueOnce(jsonResponse({ card: { ...card, version: 5 }, children: [{ ...source, id: "c3" }] }));
    vi.stubGlobal("fetch", fetch);
    const api = new NagareApi("owner-secret");

    await api.mergeCard("a/b", card.id, { expectedVersion: 3, sourceCardId: source.id, sourceExpectedVersion: 8 });
    await api.splitCard("a/b", card.id, { expectedVersion: 4, remainingDescription: "Keep this", cards: [{ title: "Child", lane: "Next" }] });

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/projects/a%2Fb/cards/c1/merge", expect.objectContaining({
      method: "POST", body: JSON.stringify({ expectedVersion: 3, sourceCardId: "c2", sourceExpectedVersion: 8 }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/projects/a%2Fb/cards/c1/split", expect.objectContaining({
      method: "POST", body: JSON.stringify({ expectedVersion: 4, remainingDescription: "Keep this", cards: [{ title: "Child", lane: "Next" }] }),
    }));
  });

  it("encodes project browsing filters and optimistic lane revisions", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ cards: [], nextBefore: null }))
      .mockResolvedValueOnce(jsonResponse({ lanes: ["One", "Two"], revision: "r2" }));
    vi.stubGlobal("fetch", fetch);
    const api = new NagareApi("owner-secret");

    await api.searchCards("a/b", { q: "ship now", status: "ready", lane: "Release / QA", limit: 30 });
    await api.reorderLane("a/b", { lane: "Two", beforeLane: "One", expectedRevision: "r1" });

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/projects/a%2Fb/cards?q=ship+now&status=ready&lane=Release+%2F+QA&limit=30", expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/projects/a%2Fb/lanes/reorder", expect.objectContaining({
      method: "POST", body: JSON.stringify({ lane: "Two", beforeLane: "One", expectedRevision: "r1" }),
    }));
  });

  it("loads a comment page and appends with an idempotency request ID", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ comments: [], nextBefore: null }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        comment: { id: "m1", body: "Ready to ship", author: "owner", createdAt: "2026-12-28T07:00:00Z" },
        card: { ...card, commentCount: 3 },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const api = new NagareApi("owner-secret");

    await api.comments("a/b", "card one", "m/50");
    await api.addComment("a/b", "card one", "Ready to ship", "request.1");

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/projects/a%2Fb/cards/card%20one/comments?before=m%2F50", expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/projects/a%2Fb/cards/card%20one/comments", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ body: "Ready to ship", requestId: "request.1" }),
    }));
  });

  it("loads archived cards and sends optimistic versions for archive transitions", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ cards: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...card, archivedAt: "2026-12-28T08:00:00Z" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...card, archivedAt: null }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const api = new NagareApi("owner-secret");

    await api.archive("a/b");
    await api.archiveCard("a/b", card);
    await api.restoreCard("a/b", card);

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/projects/a%2Fb/archive", expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/projects/a%2Fb/cards/c1/archive", expect.objectContaining({
      method: "POST", body: JSON.stringify({ expectedVersion: 3 }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(3, "/api/v1/projects/a%2Fb/cards/c1/restore", expect.objectContaining({
      method: "POST", body: JSON.stringify({ expectedVersion: 3 }),
    }));
  });

  it("manages project agent tokens with encoded route inputs", async () => {
    const active = { id: "token/1", project: "a/b", label: "Release agent", createdAt: "2026-12-28T08:00:00Z", revokedAt: null };
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ tokens: [active] }))
      .mockResolvedValueOnce(jsonResponse({ credential: active, token: "nagare_agent_secret" }, 201))
      .mockResolvedValueOnce(jsonResponse({ ...active, revokedAt: "2026-12-28T09:00:00Z" }));
    vi.stubGlobal("fetch", fetch);
    const api = new NagareApi("owner-secret");
    const createController = new AbortController();

    expect(await api.agentTokens("a/b")).toEqual([active]);
    await api.createAgentToken("a/b", "Release agent", createController.signal);
    await api.revokeAgentToken("a/b", "token/1");

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/projects/a%2Fb/agent-tokens", expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/projects/a%2Fb/agent-tokens", expect.objectContaining({
      method: "POST", body: JSON.stringify({ label: "Release agent" }), signal: createController.signal,
    }));
    expect(fetch).toHaveBeenNthCalledWith(3, "/api/v1/projects/a%2Fb/agent-tokens/token%2F1/revoke", expect.objectContaining({
      method: "POST",
    }));
  });

  it("previews and commits a Markdown import with an idempotency receipt", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [], skipped: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ requestId: "import.1", cardIds: ["c2"] }), { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    const api = new NagareApi("owner-secret");

    await api.previewMarkdownImport("a/b", "- [ ] Ship");
    const expectedCandidates = [{ line: 1, title: "Ship", lane: "General" }];
    await api.importMarkdown("a/b", { source: "- [ ] Ship", expectedCandidates, requestId: "import.1" });

    expect(fetch).toHaveBeenNthCalledWith(1, "/api/v1/projects/a%2Fb/imports/markdown/preview", expect.objectContaining({
      method: "POST", body: JSON.stringify({ source: "- [ ] Ship" }),
    }));
    expect(fetch).toHaveBeenNthCalledWith(2, "/api/v1/projects/a%2Fb/imports/markdown", expect.objectContaining({
      method: "POST", body: JSON.stringify({ source: "- [ ] Ship", expectedCandidates, requestId: "import.1" }),
    }));
  });

  it("parses fragmented CRLF event streams and sends the token in a header", async () => {
    const encoder = new TextEncoder();
    const chunks = [
      "event: ready\r",
      "\ndata: {}\r\n\r",
      "\n: heartbeat\r\n\r\nevent: board\r\ndata: {\"project\":\"aleph\"}\r\n\r\n",
      "event: ignored\ndata: {}\n\nevent: projects\ndata: {}\n\n",
    ];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    });
    const fetch = vi.fn().mockResolvedValue(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetch);
    const events: unknown[] = [];

    await new NagareApi("owner-secret").listenForEvents(new AbortController().signal, (event) => { events.push(event); });

    expect(events).toEqual([{ type: "ready" }, { type: "board", project: "aleph" }, { type: "projects" }]);
    expect(fetch).toHaveBeenCalledWith("/api/v1/events", expect.objectContaining({
      headers: { Authorization: "Bearer owner-secret", Accept: "text/event-stream" },
    }));
  });

  it("cancels a stream that exceeds the event buffer limit", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("x".repeat(65 * 1024))); },
      cancel() { cancelled = true; },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    })));

    await expect(new NagareApi("owner-secret").listenForEvents(new AbortController().signal, () => undefined))
      .rejects.toThrow("oversized event");
    expect(cancelled).toBe(true);
  });
});

describe("board reconciliation", () => {
  it("keeps newer local writes while accepting equal-version rank changes", () => {
    const localNewer = { ...card, id: "local-newer", version: 5, rank: 1 };
    const equalVersion = { ...card, id: "equal", version: 3, rank: 1 };
    const localOnly = { ...card, id: "local-only", version: 1 };
    const refreshed = reconcileBoard(
      { cards: [localNewer, equalVersion, localOnly] },
      { cards: [{ ...localNewer, version: 4, rank: 20 }, { ...equalVersion, rank: 9 }] },
      true,
    );

    expect(refreshed.cards.find((item) => item.id === "local-newer")).toEqual(localNewer);
    expect(refreshed.cards.find((item) => item.id === "equal")?.rank).toBe(9);
    expect(refreshed.cards.find((item) => item.id === "local-only")).toEqual(localOnly);
  });

  it("does not let a delayed mutation response replace an equal or newer snapshot", () => {
    const snapshot = { ...card, version: 4, rank: 7 };

    expect(mergeLocalCard({ cards: [snapshot] }, { ...snapshot, rank: 1 }).cards).toEqual([snapshot]);
    expect(mergeLocalCard({ cards: [snapshot] }, { ...snapshot, version: 3, rank: 1 }).cards).toEqual([snapshot]);
  });

  it("merges comment metadata monotonically without losing fresh same-version ranks", () => {
    const cached = { ...card, rank: 2, commentCount: 5, updatedAt: "2026-12-28T06:00:00Z" };
    const delayedComment = { ...card, rank: 99, commentCount: 6, updatedAt: "2026-12-28T07:00:00Z" };
    const snapshot = { ...card, rank: 8, commentCount: 4, updatedAt: "2026-12-28T05:00:00Z" };

    expect(mergeLocalCard({ cards: [cached] }, delayedComment).cards[0]).toMatchObject({
      rank: 2, commentCount: 6, updatedAt: "2026-12-28T07:00:00Z",
    });
    expect(reconcileBoard({ cards: [cached] }, { cards: [snapshot] }, false).cards[0]).toMatchObject({
      rank: 8, commentCount: 5, updatedAt: "2026-12-28T06:00:00Z",
    });
  });

  it("does not resurrect a card omitted by an authoritative board snapshot", () => {
    const empty = { cards: [] };
    expect(mergeExistingCard(empty, { ...card, version: 4 })).toBe(empty);
  });

  it("keeps the server lane order on board snapshots", () => {
    expect(reconcileBoard({ cards: [card], lanes: ["Old"] }, { cards: [card], lanes: ["Release", "General"] }, false).lanes)
      .toEqual(["Release", "General"]);
  });

  it("appends actual lanes missing from the saved order without showing stale lanes", () => {
    expect(orderedBoardLanes({ cards: [{ ...card, lane: "Beta" }, { ...card, id: "c2", lane: "Alpha" }], lanes: ["Stale", "Beta"] }))
      .toEqual(["Beta", "Alpha"]);
  });
});

describe("compactAge", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  it("keeps status age compact without implying active work time", () => {
    expect(compactAge("2026-12-27T11:24:00Z", now)).toBe("36m");
    expect(compactAge("2026-12-25T10:00:00Z", now)).toBe("2d");
    expect(compactAge(undefined, now)).toBeNull();
  });
});

describe("activityKindLabel", () => {
  it("turns API event kinds into readable labels", () => {
    expect(activityKindLabel("card_merged")).toBe("Card merged");
    expect(activityKindLabel("laneReordered")).toBe("Lane reordered");
  });
});
