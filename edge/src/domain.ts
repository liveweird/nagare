export const cardStatuses = [
  "new",
  "accepted",
  "ready",
  "in_progress",
  "on_hold",
  "releasing",
  "done",
] as const;

export type CardStatus = (typeof cardStatuses)[number];

export interface Project {
  slug: string;
  name: string;
}

export interface AttentionRequest {
  question: string;
  blocking: boolean;
  requestedBy: "owner" | "agent";
}

export interface Card {
  id: string;
  title: string;
  lane: string;
  status: CardStatus;
  rank: number;
  version: number;
  statusSince?: string;
  updatedAt?: string;
  attention: AttentionRequest | null;
  lastAnswer?: string | null;
}

export interface ProjectsResponse {
  projects: Project[];
}

export interface BoardResponse {
  cards: Card[];
}
