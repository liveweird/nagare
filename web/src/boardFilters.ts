import type { Card, Status } from "./types";

export const BOARD_FLAGS = ["requires_attention", "focus"] as const;
export type BoardFlag = (typeof BOARD_FLAGS)[number];
export const FLAG_LABELS: Record<BoardFlag, string> = {
  requires_attention: "Requires attention",
  focus: "Focus",
};

const UNIT_MS = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

export interface BoardTimeWindow {
  amount: string;
  unit: keyof typeof UNIT_MS;
}

interface BoardTimeCutoffs {
  changed: number | null;
  unchanged: number | null;
}

export interface BoardFilters {
  title: string;
  cardId: string;
  description: string;
  statuses: Status[];
  lanes: string[];
  tags: string[];
  flags: BoardFlag[];
  changed: BoardTimeWindow;
  unchanged: BoardTimeWindow;
}

export const EMPTY_BOARD_FILTERS: BoardFilters = {
  title: "", cardId: "", description: "", statuses: [], lanes: [], tags: [], flags: [],
  changed: { amount: "", unit: "minutes" }, unchanged: { amount: "", unit: "minutes" },
};

export function boardTagChoices(cards: readonly Pick<Card, "tags">[]): string[] {
  return [...new Set(cards.flatMap((card) => card.tags ?? []))].sort((a, b) => a.localeCompare(b));
}

export function boardCutoff({ amount, unit }: BoardTimeWindow, now: number): number | null {
  const wholeAmount = Number(amount);
  const duration = wholeAmount * UNIT_MS[unit];
  return Number.isInteger(wholeAmount) && wholeAmount > 0 && Number.isSafeInteger(duration) ? now - duration : null;
}

export function boardFilterCount(filters: BoardFilters, cutoffs: BoardTimeCutoffs): number {
  return [filters.title.trim(), filters.cardId.trim(), filters.description.trim(), filters.statuses.length, filters.lanes.length,
    filters.tags.length, filters.flags.length, cutoffs.changed !== null, cutoffs.unchanged !== null].filter(Boolean).length;
}

export function matchesBoardFlag(card: Card, flag: BoardFlag): boolean {
  return flag === "focus" ? card.focused === true : card.attention?.blocking === true;
}

function matchesBoardTime(updatedAt: Card["updatedAt"], { changed, unchanged }: BoardTimeCutoffs): boolean {
  if (changed === null && unchanged === null) return true;
  if (updatedAt == null) return false;
  const timestamp = Date.parse(updatedAt);
  return (changed === null || timestamp >= changed) && (unchanged === null || timestamp < unchanged);
}

export function filterBoardCards(cards: Card[], filters: BoardFilters, cutoffs: BoardTimeCutoffs): Card[] {
  const title = filters.title.trim().toLowerCase();
  const cardIdQuery = filters.cardId.trim();
  const cardId = cardIdQuery.replace(/^#/, "");
  const description = filters.description.trim().toLowerCase();

  return cards.filter((card) =>
    (!title || card.title.toLowerCase().includes(title))
    && (!cardIdQuery || card.id === cardId)
    && (!description || (card.description ?? "").toLowerCase().includes(description))
    && (!filters.statuses.length || filters.statuses.includes(card.status))
    && (!filters.lanes.length || filters.lanes.includes(card.lane))
    && filters.tags.every((tag) => card.tags?.includes(tag))
    && filters.flags.every((flag) => matchesBoardFlag(card, flag))
    && matchesBoardTime(card.updatedAt, cutoffs)
  );
}
