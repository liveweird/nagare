import { useCallback, useRef, useState } from "react";
import type { NagareApi } from "./api";
import { mergeExistingCard, mergeLocalCard, reconcileBoard } from "./boardSnapshot";
import { errorMessage } from "./errors";
import type { Board, Card, Project } from "./types";

export type BoardRead = { received: boolean; error?: string; retrying?: boolean };
export const EMPTY_BOARD: Board = { cards: [] };
export const PENDING_BOARD: BoardRead = { received: false };

export function useWorkspace(api: NagareApi | null) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [boards, setBoards] = useState<Record<string, Board>>({});
  const [boardReads, setBoardReads] = useState<Record<string, BoardRead>>({});
  const [archives, setArchives] = useState<Record<string, Board>>({});
  const [archiveLoading, setArchiveLoading] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSequences = useRef<Record<string, number>>({});
  const archiveRequestSequences = useRef<Record<string, number>>({});

  const loadProjects = useCallback(async () => {
    if (!api) return [];
    setLoading(true);
    try {
      const loaded = await api.listProjects();
      setProjects(loaded);
      setError(null);
      return loaded;
    } catch (reason) {
      setError(errorMessage(reason));
      throw reason;
    } finally {
      setLoading(false);
    }
  }, [api]);

  const loadBoard = useCallback(async (slug: string) => {
    if (!api) return;
    const sequence = (requestSequences.current[slug] ?? 0) + 1;
    requestSequences.current[slug] = sequence;
    setBoardReads((current) => current[slug]?.error && !current[slug].retrying
      ? { ...current, [slug]: { ...current[slug], retrying: true } } : current);
    try {
      const board = await api.board(slug);
      if (requestSequences.current[slug] !== sequence) return;
      setBoards((current) => ({
        ...current,
        [slug]: reconcileBoard(current[slug] ?? EMPTY_BOARD, board, false),
      }));
      setBoardReads((current) => current[slug]?.received && !current[slug].error
        ? current : { ...current, [slug]: { received: true } });
    } catch (reason) {
      if (requestSequences.current[slug] !== sequence) return;
      setBoardReads((current) => ({
        ...current,
        [slug]: { received: current[slug]?.received ?? false, error: errorMessage(reason) },
      }));
    }
  }, [api]);

  const loadArchive = useCallback(async (slug: string) => {
    if (!api) return;
    const sequence = (archiveRequestSequences.current[slug] ?? 0) + 1;
    archiveRequestSequences.current[slug] = sequence;
    setArchiveLoading((current) => ({ ...current, [slug]: true }));
    try {
      const archive = await api.archive(slug);
      if (archiveRequestSequences.current[slug] !== sequence) return;
      setArchives((current) => ({ ...current, [slug]: reconcileBoard(current[slug] ?? EMPTY_BOARD, archive, false) }));
      setError(null);
    } catch (reason) {
      if (archiveRequestSequences.current[slug] === sequence) setError(errorMessage(reason));
    } finally {
      if (archiveRequestSequences.current[slug] === sequence) setArchiveLoading((current) => ({ ...current, [slug]: false }));
    }
  }, [api]);

  const loadAllBoards = useCallback(async (items: Project[]) => {
    await Promise.all(items.map((project) => loadBoard(project.slug)));
  }, [loadBoard]);

  const invalidateBoardReads = useCallback((project: string) => {
    requestSequences.current[project] = (requestSequences.current[project] ?? 0) + 1;
  }, []);

  const invalidateMembershipReads = useCallback((project: string) => {
    requestSequences.current[project] = (requestSequences.current[project] ?? 0) + 1;
    archiveRequestSequences.current[project] = (archiveRequestSequences.current[project] ?? 0) + 1;
  }, []);

  const storeCreatedCard = useCallback((project: string, card: Card) => {
    invalidateBoardReads(project);
    setBoards((current) => ({ ...current, [project]: mergeLocalCard(current[project] ?? EMPTY_BOARD, card) }));
  }, [invalidateBoardReads]);

  const storeUpdatedCard = useCallback((project: string, card: Card) => {
    invalidateBoardReads(project);
    setBoards((current) => ({ ...current, [project]: mergeExistingCard(current[project] ?? EMPTY_BOARD, card) }));
  }, [invalidateBoardReads]);

  const storeLinkedCard = useCallback((project: string, card: Card) => {
    const setCollection = card.archivedAt ? setArchives : setBoards;
    setCollection((current) => ({ ...current, [project]: mergeLocalCard(current[project] ?? EMPTY_BOARD, card) }));
  }, []);

  return {
    projects, boards, boardReads, archives, archiveLoading, loading, error, setError,
    loadProjects, loadBoard, loadArchive, loadAllBoards, invalidateMembershipReads,
    storeCreatedCard, storeUpdatedCard, storeLinkedCard,
  };
}
