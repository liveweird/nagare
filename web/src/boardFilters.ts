import type { Card, Status } from "./types";

export const BOARD_FLAGS = ["requires_attention", "focus"] as const;
export type BoardFlag = (typeof BOARD_FLAGS)[number];
export const FLAG_LABELS: Record<BoardFlag, string> = {
  requires_attention: "Requires attention",
  focus: "Focus",
};

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

export interface BoardFilters {
  title: string;
  description: string;
  statuses: Status[];
  lanes: string[];
  tags: string[];
  flags: BoardFlag[];
  changedAmount: string;
  changedUnit: keyof typeof UNIT_MS;
}

export const EMPTY_BOARD_FILTERS: BoardFilters = {
  title: "", description: "", statuses: [], lanes: [], tags: [], flags: [], changedAmount: "", changedUnit: "minutes",
};

export function boardTagChoices(cards: readonly Pick<Card, "tags">[]): string[] {
  return [...new Set(cards.flatMap((card) => card.tags ?? []))].sort((a, b) => a.localeCompare(b));
}

export function boardCutoff(filters: BoardFilters, now: number): number | null {
  const amount = Number(filters.changedAmount);
  const window = amount * UNIT_MS[filters.changedUnit];
  return Number.isInteger(amount) && amount > 0 && Number.isSafeInteger(window) ? now - window : null;
}

export function boardFilterCount(filters: BoardFilters, cutoff: number | null): number {
  return [filters.title.trim(), filters.description.trim(), filters.statuses.length, filters.lanes.length,
    filters.tags.length, filters.flags.length, cutoff !== null].filter(Boolean).length;
}

export function matchesBoardFlag(card: Card, flag: BoardFlag): boolean {
  return flag === "focus" ? card.focused === true : card.attention?.blocking === true;
}

export function filterBoardCards(cards: Card[], filters: BoardFilters, cutoff: number | null): Card[] {
  const title = filters.title.trim().toLowerCase();
  const description = filters.description.trim().toLowerCase();

  return cards.filter((card) =>
    (!title || card.title.toLowerCase().includes(title))
    && (!description || (card.description ?? "").toLowerCase().includes(description))
    && (!filters.statuses.length || filters.statuses.includes(card.status))
    && (!filters.lanes.length || filters.lanes.includes(card.lane))
    && filters.tags.every((tag) => card.tags?.includes(tag))
    && filters.flags.every((flag) => matchesBoardFlag(card, flag))
    && (cutoff === null || (card.updatedAt != null && Date.parse(card.updatedAt) >= cutoff))
  );
}
