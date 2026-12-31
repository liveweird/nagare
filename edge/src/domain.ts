export const cardStatuses = [
  "new",
  "accepted",
  "ready",
  "in_progress",
  "on_hold",
  "feedback",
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

export interface RelatedCard {
  id: string;
  title: string;
  status: CardStatus;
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
  cachedInputTokens?: number | null | undefined;
  cacheWriteInputTokens?: number | null | undefined;
  reasoningOutputTokens?: number | null | undefined;
}

export interface AgentRunSnapshot {
  client: "claude_code" | "codex" | "other";
  state: "active" | "idle" | "finished";
  estimateMinutes: { min: number; max: number } | null;
  usage: TokenUsage[];
}

export interface ClientTokenUsage extends TokenUsage {
  client: AgentRunSnapshot["client"];
}

export interface AgentRun extends AgentRunSnapshot {
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface AgentRunReport extends AgentRunSnapshot {
  runId: string;
  sequence: number;
}

export type RelationshipChange = { expectedVersion: number } & (
  | { action: "set_parent" | "add_prerequisite" | "remove_prerequisite"; relatedCardId: string; blocking?: boolean }
  | { action: "clear_parent" }
);

export type ChecklistChange = { expectedVersion: number } & (
  | { action: "add"; text: string }
  | { action: "rename"; itemId: string; text: string }
  | { action: "set_checked"; itemId: string; checked: boolean }
  | { action: "remove"; itemId: string }
);

export interface Card {
  id: string;
  externalId?: string | null;
  title: string;
  lane: string;
  description: string;
  tags: string[];
  focused?: boolean;
  commentCount: number;
  archivedAt: string | null;
  status: CardStatus;
  rank: number;
  version: number;
  statusSince?: string;
  updatedAt?: string;
  attention: AttentionRequest | null;
  lastAnswer?: string | null;
  parent: RelatedCard | null;
  children: RelatedCard[];
  prerequisites: RelatedCard[];
  dependents: RelatedCard[];
  checklist: ChecklistItem[];
  agentRun?: AgentRun | null;
  agentUsage?: TokenUsage[];
  agentUsageByClient?: ClientTokenUsage[];
}

export interface MarkdownCandidate {
  line: number;
  title: string;
  lane: string;
}

export interface MarkdownPreview {
  candidates: MarkdownCandidate[];
  skipped: { line: number; reason: string }[];
}

export interface MarkdownReceipt {
  requestId: string;
  cardIds: string[];
}

export interface StructuredCardInput {
  ref: string;
  title: string;
  lane?: string;
  description?: string;
  tags?: string[];
  focused?: boolean;
  status?: CardStatus;
  completed?: boolean;
  externalId?: string | null;
  archived?: boolean;
  parentRef?: string | null;
  prerequisites?: { ref: string; blocking?: boolean }[];
  checklist?: { text: string; checked?: boolean; depth?: number }[];
}

export interface ProjectExport {
  formatVersion: 1;
  project: unknown;
  lanes: unknown;
  cards: unknown;
  activity: unknown;
  [key: string]: unknown;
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
  lanes?: string[];
}

export interface LaneLayout {
  lanes: string[];
  revision: string;
}

export interface ProjectOverview {
  totalCards: number;
  byStatus: { status: CardStatus; count: number }[];
  lanes: { name: string; count: number }[];
  attentionCount: number;
  blockedCount: number;
  recentCount: number;
  activityCursor: string | null;
}

export interface CardSearchResult {
  id: string;
  title: string;
  lane: string;
  status: CardStatus;
  rank: number;
  version: number;
  needsAttention: boolean;
  blocked: boolean;
  commentCount: number;
  updatedAt: string;
}

export interface CardSearchPage {
  cards: CardSearchResult[];
  nextBefore: string | null;
}

export interface ProjectActivityEvent {
  id: string;
  cardId: string | null;
  title: string | null;
  kind: string;
  actor: "owner" | "agent";
  detail: string;
  createdAt: string;
  archived: boolean;
}

export interface ProjectActivity {
  events: ProjectActivityEvent[];
  nextBefore: string | null;
  latestEventId: string | null;
}

export interface ProjectChange {
  id: string;
  cardId: string | null;
  kind: string;
  actor: "owner" | "agent";
  fromStatus: CardStatus | null;
  status: CardStatus | null;
  createdAt: string;
}

export interface ProjectChanges {
  events: ProjectChange[];
  cursor: string;
  hasMore: boolean;
}
