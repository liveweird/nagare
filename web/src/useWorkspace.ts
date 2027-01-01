import { useCallback, useEffect, useMemo, useState } from "react";
import type { NagareApi } from "./api";
import { mergeExistingCard, mergeLocalCard, reconcileBoard, removeCardFromSnapshot } from "./boardSnapshot";
import { errorMessage } from "./errors";
import type { Board, Card, Project } from "./types";
import { createWorkspaceReads, type ReadReason } from "./workspaceReads";

export type BoardRead = { received: boolean; error?: string; retrying?: boolean };
export const EMPTY_BOARD: Board = { cards: [] };
export const PENDING_BOARD: BoardRead = { received: false };

interface BoardState {
  boards: Record<string, Board>;
  boardReads: Record<string, BoardRead>;
  attentionCounts: Record<string, number>;
}

const countQuestions = (board: Board) => board.cards.filter((card) => card.attention).length;
const boardKey = (project: string) => `board:${project}`;
const archiveKey = (project: string) => `archive:${project}`;
const overviewKey = (project: string) => `overview:${project}`;

export function useWorkspace(api: NagareApi) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [boardState, setBoardState] = useState<BoardState>({ boards: {}, boardReads: {}, attentionCounts: {} });
  const [archives, setArchives] = useState<Record<string, Board>>({});
  const [archiveLoading, setArchiveLoading] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { reads, projectReads, countReads } = useMemo(() => ({
    reads: createWorkspaceReads<void>(50),
    projectReads: createWorkspaceReads<Project[]>(0),
    countReads: new Map<string, number>(),
  }), [api]);

  useEffect(() => () => {
    reads.cancelAll();
    projectReads.cancelAll();
  }, [reads, projectReads]);

  const beginCountRead = useCallback((slug: string) => {
    const sequence = (countReads.get(slug) ?? 0) + 1;
    countReads.set(slug, sequence);
    return () => countReads.get(slug) === sequence;
  }, [countReads]);

  const loadProjects = useCallback((reason?: ReadReason) => projectReads.read("projects", async ({ signal, canCommit }) => {
    setLoading(true);
    try {
      const loaded = await api.listProjects(signal);
      if (canCommit()) {
        setProjects(loaded);
        setError(null);
      }
      return loaded;
    } catch (reason) {
      if (canCommit()) setError(errorMessage(reason));
      throw reason;
    } finally {
      if (canCommit()) setLoading(false);
    }
  }, reason), [api, projectReads]);

  const loadBoard = useCallback((slug: string, reason?: ReadReason) => {
    setBoardState((current) => {
      const read = current.boardReads[slug];
      return read?.error && !read.retrying
        ? { ...current, boardReads: { ...current.boardReads, [slug]: { ...read, retrying: true } } } : current;
    });
    return reads.read(boardKey(slug), async ({ signal, canCommit }) => {
      const canUpdateCount = beginCountRead(slug);
      try {
        const board = await api.board(slug, signal);
        if (!canCommit()) return;
        const countIsCurrent = canUpdateCount();
        setBoardState((current) => ({
          boards: { ...current.boards, [slug]: reconcileBoard(current.boards[slug] ?? EMPTY_BOARD, board) },
          boardReads: current.boardReads[slug]?.received && !current.boardReads[slug].error
            ? current.boardReads : { ...current.boardReads, [slug]: { received: true } },
          attentionCounts: countIsCurrent
            ? { ...current.attentionCounts, [slug]: countQuestions(board) } : current.attentionCounts,
        }));
      } catch (reason) {
        if (!canCommit()) return;
        setBoardState((current) => ({
          ...current,
          boardReads: {
            ...current.boardReads,
            [slug]: { received: current.boardReads[slug]?.received ?? false, error: errorMessage(reason) },
          },
        }));
      }
    }, reason);
  }, [api, beginCountRead, reads]);

  const loadOverview = useCallback((slug: string, reason?: ReadReason) =>
    reads.read(overviewKey(slug), async ({ signal, canCommit }) => {
      const canUpdateCount = beginCountRead(slug);
      try {
        const { attentionCount } = await api.overview(slug, { signal, priority: "low" });
        if (canCommit() && canUpdateCount()) setBoardState((current) =>
          current.attentionCounts[slug] === attentionCount
            ? current : { ...current, attentionCounts: { ...current.attentionCounts, [slug]: attentionCount } });
      } catch {
        // Keep the last badge count. Needs you loads full boards with visible retry.
      }
    }, reason), [api, beginCountRead, reads]);

  const loadArchive = useCallback((slug: string, reason?: ReadReason) => {
    setArchiveLoading((current) => current[slug] ? current : { ...current, [slug]: true });
    return reads.read(archiveKey(slug), async ({ signal, canCommit }) => {
      try {
        const archive = await api.archive(slug, signal);
        if (!canCommit()) return;
        setArchives((current) => ({ ...current, [slug]: reconcileBoard(current[slug] ?? EMPTY_BOARD, archive) }));
        setError(null);
      } catch (reason) {
        if (canCommit()) setError(errorMessage(reason));
      } finally {
        if (canCommit()) setArchiveLoading((current) => ({ ...current, [slug]: false }));
      }
    }, reason);
  }, [api, reads]);

  const loadAllBoards = useCallback(async (items: Project[], reason?: ReadReason) => {
    await Promise.all(items.map((project) => loadBoard(project.slug, reason)));
  }, [loadBoard]);

  const invalidateBoard = useCallback((project: string) => {
    reads.invalidate(boardKey(project));
    reads.cancel(overviewKey(project));
    beginCountRead(project);
  }, [beginCountRead, reads]);

  const refreshBoard = useCallback((project: string) => {
    invalidateBoard(project);
    return loadBoard(project);
  }, [invalidateBoard, loadBoard]);

  const storeCard = useCallback((project: string, card: Card, merge: typeof mergeLocalCard) => {
    invalidateBoard(project);
    setBoardState((current) => ({
      ...current,
      boards: { ...current.boards, [project]: merge(current.boards[project] ?? EMPTY_BOARD, card) },
    }));
    void loadBoard(project);
  }, [invalidateBoard, loadBoard]);

  const storeCreatedCard = useCallback((project: string, card: Card) => storeCard(project, card, mergeLocalCard), [storeCard]);
  const storeUpdatedCard = useCallback((project: string, card: Card) => storeCard(project, card, mergeExistingCard), [storeCard]);

  const storeMembershipChange = useCallback((project: string, card: Card) => {
    reads.invalidate(archiveKey(project));
    if (card.archivedAt) {
      storeCard(project, card, removeCardFromSnapshot);
    } else {
      setArchives((current) => ({ ...current, [project]: removeCardFromSnapshot(current[project] ?? EMPTY_BOARD, card) }));
      void refreshBoard(project);
    }
    void loadArchive(project);
  }, [loadArchive, reads, refreshBoard, storeCard]);

  const storeLinkedCard = useCallback((project: string, card: Card) => {
    // The card lookup can observe a membership change after a snapshot started.
    reads.invalidate(card.archivedAt ? archiveKey(project) : boardKey(project));
    if (card.archivedAt) setArchives((current) => ({ ...current, [project]: mergeLocalCard(current[project] ?? EMPTY_BOARD, card) }));
    else setBoardState((current) => ({
      ...current,
      boards: { ...current.boards, [project]: mergeLocalCard(current.boards[project] ?? EMPTY_BOARD, card) },
    }));
  }, [reads]);

  return {
    projects, ...boardState, archives, archiveLoading, loading, error, setError,
    loadProjects, loadBoard, loadOverview, loadArchive, loadAllBoards, refreshBoard,
    storeCreatedCard, storeUpdatedCard, storeMembershipChange, storeLinkedCard,
  };
}
