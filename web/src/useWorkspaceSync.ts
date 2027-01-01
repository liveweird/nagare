import { useCallback, useEffect, type RefObject } from "react";
import { ApiError, type BoardEvent, type NagareApi } from "./api";
import type { useWorkspace } from "./useWorkspace";

export type View = { type: "needs" } | { type: "board"; project: string; lane?: string } | { type: "archive"; project: string } | { type: "changelog" };

function abortableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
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
  viewRef: RefObject<View>,
  workspace: ReturnType<typeof useWorkspace>,
  onInvalid: (message: string) => void,
) {
  const refreshWorkspace = useCallback(async () => {
    const projects = await workspace.loadProjects();
    await workspace.loadAllBoards(projects);
  }, [workspace.loadProjects, workspace.loadAllBoards]);

  const reconcileWorkspace = useCallback(async () => {
    try {
      await refreshWorkspace();
      const currentView = viewRef.current;
      if (currentView.type === "archive") await workspace.loadArchive(currentView.project);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) onInvalid(error.message);
    }
  }, [onInvalid, refreshWorkspace, workspace.loadArchive]);

  useEffect(() => {
    if (!authenticated) return;
    const refresh = () => {
      if (document.visibilityState === "visible") void reconcileWorkspace();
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
    const receive = async (event: BoardEvent) => {
      if (event.type === "board") {
        const tasks = [workspace.loadBoard(event.project)];
        const currentView = viewRef.current;
        if (currentView.type === "archive" && currentView.project === event.project) tasks.push(workspace.loadArchive(event.project));
        await Promise.all(tasks);
      } else {
        await refreshWorkspace();
        const currentView = viewRef.current;
        if (currentView.type === "archive") await workspace.loadArchive(currentView.project);
      }
    };
    const listen = async () => {
      let delay = 500;
      while (!controller.signal.aborted) {
        try {
          await api.listenForEvents(controller.signal, receive);
          delay = 500;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
            onInvalid(error.message);
            return;
          }
        }
        await abortableDelay(delay, controller.signal);
        delay = Math.min(delay * 2, 5_000);
      }
    };
    void listen();
    return () => controller.abort();
  }, [api, authenticated, onInvalid, refreshWorkspace, workspace.loadArchive, workspace.loadBoard]);
}
