export const STATUSES = ["new", "accepted", "ready", "in_progress", "on_hold", "feedback", "releasing", "done"] as const;

export type Status = (typeof STATUSES)[number];
export type Actor = "owner" | "agent";
export type CardId = string;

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

export interface CardReference {
  id: CardId;
  title: string;
  status: Status;
  archived: boolean;
  blocking?: boolean;
}

export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
  depth?: number;
}

export interface TokenUsage {
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number | null;
  cacheWriteInputTokens?: number | null;
  reasoningOutputTokens?: number | null;
}

export interface AgentRun {
  client: "claude_code" | "codex" | "other";
  state: "active" | "idle" | "finished";
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
  estimateMinutes: { min: number; max: number } | null;
  usage: TokenUsage[];
}

export interface ClientTokenUsage extends TokenUsage {
  client: AgentRun["client"];
}

export interface Card {
  id: CardId;
  externalId?: string | null;
  title: string;
  lane: string;
  status: Status;
  rank: number;
  version: number;
  description: string;
  tags: string[];
  focused?: boolean;
  attention: Attention | null;
  lastAnswer?: string | null;
  statusSince?: string | null;
  updatedAt?: string | null;
  commentCount: number;
  archivedAt?: string | null;
  parent?: CardReference | null;
  children?: CardReference[];
  prerequisites?: CardReference[];
  dependents?: CardReference[];
  checklist?: ChecklistItem[];
  agentRun?: AgentRun | null;
  agentUsage?: TokenUsage[];
  agentUsageByClient?: ClientTokenUsage[];
}

export interface StructuredImportCard {
  ref: string;
  title: string;
  lane?: string;
  description?: string;
  tags?: string[];
  focused?: boolean;
  status?: Status;
  completed?: boolean;
  externalId?: string | null;
  archived?: boolean;
  parentRef?: string;
  prerequisites?: { ref: string; blocking?: boolean }[];
  checklist?: { text: string; checked?: boolean; depth?: number }[];
}

export interface CardComment {
  id: string;
  body: string;
  author: Actor;
  createdAt: string;
}

export interface CardStatusVisit {
  status: Status;
  startedAt: string;
  endedAt: string | null;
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
  lanes?: string[];
}

export interface ProjectOverview {
  totalCards: number;
  byStatus: { status: Status; count: number }[];
  lanes: { name: string; count: number }[];
  attentionCount: number;
  blockedCount: number;
  recentCount: number;
  activityCursor: string | null;
}

export interface CardSearchResult {
  id: CardId;
  title: string;
  lane: string;
  status: Status;
  rank: number;
  version: number;
  needsAttention: boolean;
  blocked: boolean;
  commentCount: number;
  updatedAt: string;
}

export interface CardsPage {
  cards: CardSearchResult[];
  nextBefore: string | null;
}

export interface ActivityEvent {
  id: string;
  cardId: CardId | null;
  title: string | null;
  kind: string;
  actor: Actor;
  detail: string;
  createdAt: string;
  archived: boolean;
}

export interface ActivityPage {
  events: ActivityEvent[];
  nextBefore: string | null;
  latestEventId: string | null;
}

export interface LanesState {
  lanes: string[];
  revision: string;
}

export const STATUS_LABEL: Record<Status, string> = {
  new: "New",
  accepted: "Accepted",
  ready: "Ready",
  in_progress: "In progress",
  on_hold: "On hold",
  feedback: "Feedback",
  releasing: "Release",
  done: "Done",
};
