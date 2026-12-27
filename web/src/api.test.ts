import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NagareApi } from "./api";
import { compactAge } from "./App";
import type { Card } from "./types";

const card: Card = { id: "c1", title: "Ship it", lane: "Milestone 1", status: "ready", rank: 10, version: 3, attention: null };

describe("NagareApi", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends optimistic version and optional rank target when moving a card", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...card, status: "in_progress", version: 4 }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await new NagareApi("owner-secret").moveCard("aleph", card, "in_progress", "c2");
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/c1/move", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ status: "in_progress", expectedVersion: 3, beforeCardId: "c2" }),
      headers: expect.objectContaining({ Authorization: "Bearer owner-secret" }),
    }));
  });

  it("surfaces problem detail errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "This card changed" }), { status: 409 })));
    await expect(new NagareApi("owner-secret").moveCard("aleph", card, "done")).rejects.toEqual(new ApiError("This card changed", 409));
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
