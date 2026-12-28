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
  description: string;
  tags: string[];
  commentCount: number;
  archivedAt: string | null;
  status: CardStatus;
  rank: number;
  version: number;
  statusSince?: string;
  updatedAt?: string;
  attention: AttentionRequest | null;
  lastAnswer?: string | null;
}

export interface Comment {
  id: string;
  body: string;
  author: "owner" | "agent";
  createdAt: string;
}

export interface CommentsResponse {
  comments: Comment[];
  nextBefore: string | null;
}

export interface AddCommentResponse {
  comment: Comment;
  card: Card;
}

export interface ProjectsResponse {
  projects: Project[];
}

export interface BoardResponse {
  cards: Card[];
}
