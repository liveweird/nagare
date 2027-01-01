import { describe, expect, it } from "vitest";
import { boardCutoff, boardFilterCount, EMPTY_BOARD_FILTERS, filterBoardCards, type BoardFilters } from "./boardFilters";
import type { Card } from "./types";

const now = Date.parse("2026-12-31T12:00:00Z");
const noTimeCutoffs = { changed: null, unchanged: null };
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
  ] as const)("converts %s to a cutoff", (unit, duration) => {
    expect(boardCutoff({ amount: "2", unit }, now)).toBe(now - duration);
  });

  it.each(["", "0", "-1", "1.5", "9999999999999999"])("ignores an invalid time window %j", (amount) => {
    expect(boardCutoff({ amount, unit: "minutes" }, now)).toBeNull();
  });

  it("puts the exact cutoff in recent changes and excludes unknown times from both time filters", () => {
    const cutoff = now - 60_000;
    const older = { ...card, id: "2", updatedAt: new Date(cutoff - 1).toISOString() };
    const cards = [
      card,
      older,
      { ...card, id: "3", updatedAt: undefined },
      { ...card, id: "4", updatedAt: "invalid" },
    ];
    expect(filterBoardCards(cards, EMPTY_BOARD_FILTERS, { changed: cutoff, unchanged: null })).toEqual([card]);
    expect(filterBoardCards(cards, EMPTY_BOARD_FILTERS, { changed: null, unchanged: cutoff })).toEqual([older]);
    expect(filterBoardCards(cards, EMPTY_BOARD_FILTERS, { changed: cutoff - 1, unchanged: cutoff })).toEqual([older]);
    expect(boardFilterCount(EMPTY_BOARD_FILTERS, { changed: cutoff - 1, unchanged: cutoff })).toBe(2);
  });

  it.each(["1", " #1 "])("matches the exact card ID for %j", (cardId) => {
    const cards = [card, { ...card, id: "10" }];
    const filters = { ...EMPTY_BOARD_FILTERS, cardId };
    expect(boardFilterCount(filters, noTimeCutoffs)).toBe(1);
    expect(filterBoardCards(cards, filters, noTimeCutoffs)).toEqual([card]);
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
    expect(filterBoardCards(cards, filters, noTimeCutoffs).map((match) => match.id)).toEqual(["1", "another-status-and-lane"]);
  });
});
