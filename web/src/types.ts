export const STATUSES = ["new", "accepted", "ready", "in_progress", "on_hold", "releasing", "done"] as const;

export type Status = (typeof STATUSES)[number];
export type Actor = "owner" | "agent";

export interface Project {
  slug: string;
  name: string;
}

export interface Attention {
  question: string;
  blocking: boolean;
  requestedBy: Actor;
}

export interface Card {
  id: string;
  title: string;
  lane: string;
  status: Status;
  rank: number;
  version: number;
  attention: Attention | null;
  lastAnswer?: string | null;
  statusSince?: string | null;
  updatedAt?: string | null;
}

export interface Board {
  cards: Card[];
}

export const STATUS_LABEL: Record<Status, string> = {
  new: "New",
  accepted: "Accepted",
  ready: "Ready",
  in_progress: "In progress",
  on_hold: "On hold",
  releasing: "Releasing",
  done: "Done",
};
