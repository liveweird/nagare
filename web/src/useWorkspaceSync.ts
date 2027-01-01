import { useCallback, useEffect, useRef } from "react";
import { ApiError, type BoardEvent, type NagareApi } from "./api";
import type { useWorkspace } from "./useWorkspace";
import type { ReadReason } from "./workspaceReads";

export type View = { type: "needs" } | { type: "board"; project: string; lane?: string } | { type: "archive"; project: string } | { type: "changelog" };
type ReadScope = { type: "needs" | "background" } | { type: "board" | "archive"; project: string };

function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}

export function useWorkspaceSync(
  api: NagareApi,
  authenticated: boolean,
  scope: ReadScope,
  workspace: ReturnType<typeof useWorkspace>,
  onInvalid: (message: string) => void,
) {
  const { loadProjects, loadBoard, loadOverview, loadArchive, loadAllBoards } = workspace;
  const scopeRef = useRef(scope);
  const projectsRef = useRef(workspace.projects);
  scopeRef.current = scope;
  projectsRef.current = workspace.projects;
  const selectedProject = "project" in scope ? scope.project : undefined;
  const projectAvailable = workspace.projects.some((project) => project.slug === selectedProject);

  const refreshProject = useCallback(async (slug: string, reason?: ReadReason) => {
    const currentScope = scopeRef.current;
    const selected = "project" in currentScope && currentScope.project === slug;
    if (selected && currentScope.type === "archive") {
      await Promise.all([loadBoard(slug, reason), loadArchive(slug, reason)]);
    } else if (selected || currentScope.type === "needs") {
      await loadBoard(slug, reason);
    } else {
      await loadOverview(slug, reason);
    }
  }, [loadArchive, loadBoard, loadOverview]);

  useEffect(() => {
    if (!authenticated) return;
    if (scope.type === "needs") void loadAllBoards(projectsRef.current, "changed");
    else if (selectedProject && projectAvailable) void refreshProject(selectedProject, "changed");
  }, [authenticated, loadAllBoards, projectAvailable, refreshProject, scope.type, selectedProject]);

  const reconcileWorkspace = useCallback(async (reason: ReadReason) => {
    try {
      const loaded = await loadProjects(reason);
      if (loaded) await Promise.all(loaded.map((project) => refreshProject(project.slug, reason)));
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) onInvalid(error.message);
    }
  }, [loadProjects, onInvalid, refreshProject]);

  useEffect(() => {
    if (!authenticated) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void reconcileWorkspace("changed");
    };
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [authenticated, reconcileWorkspace]);

  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    const receive = (event: BoardEvent) => {
      // Let the stream deliver the rest of the batch while a snapshot is pending.
      if (event.type === "board") void refreshProject(event.project, "changed");
      else void reconcileWorkspace("changed");
    };
    const listen = async () => {
      let delay = 500;
      while (!controller.signal.aborted) {
        let retryAfter = 0;
        try {
          await api.listenForEvents(controller.signal, receive);
          delay = 500;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
            onInvalid(error.message);
            return;
          }
          if (error instanceof ApiError) retryAfter = error.retryAfterMs ?? 0;
        }
        await abortableDelay(Math.max(delay, retryAfter), controller.signal);
        delay = Math.min(delay * 2, 5_000);
      }
    };
    void listen();
    return () => controller.abort();
  }, [api, authenticated, onInvalid, reconcileWorkspace, refreshProject]);
}
