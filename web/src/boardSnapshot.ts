import type { Board, Card } from "./types";

export function cardCommentCount(card: Card): number {
  return Number.isInteger(card.commentCount) && (card.commentCount ?? -1) >= 0 ? card.commentCount! : 0;
}

function mergeCommentMetadata(winner: Card, first: Card, second: Card): Card {
  const timestamp = [first.updatedAt, second.updatedAt]
    .filter((value): value is string => typeof value === "string" && Number.isFinite(Date.parse(value)))
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0];
  return {
    ...winner,
    commentCount: Math.max(cardCommentCount(first), cardCommentCount(second)),
    ...(timestamp ? { updatedAt: timestamp } : {}),
  };
}

export function mergeLocalCard(board: Board, card: Card): Board {
  const current = board.cards.find((candidate) => candidate.id === card.id);
  if (!current) return { ...board, cards: [...board.cards, { ...card, commentCount: cardCommentCount(card) }] };
  const winner = current.version >= card.version ? current : card;
  const merged = {
    ...mergeCommentMetadata(winner, current, card),
    agentRun: current.agentRun ?? card.agentRun,
    agentUsage: current.agentRun ? current.agentUsage : card.agentUsage,
    agentUsageByClient: current.agentRun ? current.agentUsageByClient : card.agentUsageByClient,
  };
  return { ...board, cards: board.cards.map((candidate) => candidate.id === card.id ? merged : candidate) };
}

export function mergeExistingCard(board: Board, card: Card): Board {
  return board.cards.some((candidate) => candidate.id === card.id) ? mergeLocalCard(board, card) : board;
}

export function removeCardFromSnapshot(board: Board, card: Card): Board {
  return { ...board, cards: board.cards.filter((candidate) => candidate.id !== card.id || candidate.version > card.version) };
}

export function reconcileBoard(current: Board, incoming: Board): Board {
  const localCards = new Map(current.cards.map((card) => [card.id, card]));
  const cards = new Map(incoming.cards.map((card) => {
    const local = localCards.get(card.id);
    return [card.id, local ? mergeCommentMetadata(card, local, card) : { ...card, commentCount: cardCommentCount(card) }] as const;
  }));
  return { cards: Array.from(cards.values()), ...(incoming.lanes ? { lanes: incoming.lanes } : {}) };
}

export function orderedBoardLanes(board: Board): string[] {
  const actual = new Set(board.cards.map((card) => card.lane));
  const ordered = (board.lanes ?? []).filter((lane, index, lanes) => actual.has(lane) && lanes.indexOf(lane) === index);
  const listed = new Set(ordered);
  const unlisted = Array.from(actual).filter((lane) => !listed.has(lane)).sort((left, right) => left.localeCompare(right));
  return [...ordered, ...unlisted];
}
