import { describe, expect, it } from "vitest";
import { boardCutoff, EMPTY_BOARD_FILTERS, filterBoardCards, type BoardFilters } from "./boardFilters";
import type { Card } from "./types";

const now = Date.parse("2026-12-31T12:00:00Z");
const card: Card = {
  id: "1",
  title: "Release checklist",
  description: "Customer rollout",
  status: "ready",
  lane: "Delivery",
  rank: 1,
  version: 1,
  attention: { question: "Approve rollout?", blocking: true, requestedBy: "agent" },
  commentCount: 0,
  focused: true,
  tags: ["docs", "urgent"],
  updatedAt: new Date(now - 60_000).toISOString(),
};

describe("board filters", () => {
  it.each([
    ["minutes", 120_000],
    ["hours", 7_200_000],
    ["days", 172_800_000],
  ] as const)("converts %s to a cutoff", (changedUnit, duration) => {
    expect(boardCutoff({ ...EMPTY_BOARD_FILTERS, changedUnit, changedAmount: "2" }, now)).toBe(now - duration);
  });

  it.each(["", "0", "-1", "1.5", "9999999999999999"])("ignores an invalid time window %j", (changedAmount) => {
    expect(boardCutoff({ ...EMPTY_BOARD_FILTERS, changedAmount }, now)).toBeNull();
  });

  it("includes the exact cutoff and excludes older or unrecorded changes", () => {
    const cards = [
      card,
      { ...card, id: "older", updatedAt: new Date(now - 60_001).toISOString() },
      { ...card, id: "undated", updatedAt: undefined },
    ];
    expect(filterBoardCards(cards, EMPTY_BOARD_FILTERS, now - 60_000)).toEqual([card]);
  });

  it("combines populated fields and requires every selected tag and flag", () => {
    const filters: BoardFilters = {
      ...EMPTY_BOARD_FILTERS,
      title: " release ",
      description: "  ROLLOUT",
      statuses: ["accepted", "ready"],
      lanes: ["Design", "Delivery"],
      tags: ["docs", "urgent"],
      flags: ["requires_attention", "focus"],
    };
    const cards: Card[] = [
      card,
      { ...card, id: "another-status-and-lane", status: "accepted", lane: "Design" },
      { ...card, id: "wrong-description", description: "Draft" },
      { ...card, id: "one-tag", tags: ["docs"] },
      { ...card, id: "one-flag", focused: false },
      { ...card, id: "nonblocking", attention: { ...card.attention!, blocking: false } },
      { ...card, id: "wrong-lane", lane: "Support" },
    ];
    expect(filterBoardCards(cards, filters, null).map((match) => match.id)).toEqual(["1", "another-status-and-lane"]);
  });
});
