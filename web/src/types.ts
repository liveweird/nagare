export const STATUSES = ["new", "accepted", "ready", "in_progress", "on_hold", "releasing", "done"] as const;

export type Status = (typeof STATUSES)[number];
export type Actor = "owner" | "agent";

export interface Project {
  slug: string;
  name: string;
}

export interface AgentToken {
  id: string;
  project: string;
  label: string;
  createdAt: string;
  revokedAt: string | null;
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
  description: string;
  tags: string[];
  attention: Attention | null;
  lastAnswer?: string | null;
  statusSince?: string | null;
  updatedAt?: string | null;
  commentCount: number;
  archivedAt?: string | null;
}

export interface CardComment {
  id: string;
  body: string;
  author: Actor;
  createdAt: string;
}

export interface CommentsPage {
  comments: CardComment[];
  nextBefore: string | null;
}

export interface ImportCandidate {
  line: number;
  title: string;
  lane: string;
}

export interface ImportSkip {
  line: number;
  reason: "completed" | "code-block" | "not-a-task" | "invalid-title" | "invalid-lane" | "malformed-checkbox" | "duplicate-source" | "already-active";
}

export interface ImportPreview {
  candidates: ImportCandidate[];
  skipped: ImportSkip[];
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
