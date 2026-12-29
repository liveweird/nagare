import type { MouseEvent } from "react";

export type CardLocation = "board" | "archive";

export type WorkspaceRoute =
  | { type: "home" | "missing" | "needs" | "changelog" }
  | { type: "board" | "archive"; project: string }
  | { type: "card"; project: string; cardId: string; location?: CardLocation };

export function boardHref(project: string): string {
  return `/boards/${encodeURIComponent(project)}`;
}

export function archiveHref(project: string): string {
  return `${boardHref(project)}/archive`;
}

export function cardHref(project: string, cardId: string): string {
  return `${boardHref(project)}/cards/${encodeURIComponent(cardId)}`;
}

export function readWorkspaceRoute(pathname: string): WorkspaceRoute {
  if (pathname === "/") return { type: "home" };
  if (pathname === "/needs") return { type: "needs" };
  if (pathname === "/changelog") return { type: "changelog" };
  const match = /^\/boards\/([^/]+)(?:\/(archive)|\/cards\/([^/]+))?\/?$/.exec(pathname);
  if (!match) return { type: "missing" };
  try {
    const project = decodeURIComponent(match[1]);
    if (match[3]) return { type: "card", project, cardId: decodeURIComponent(match[3]) };
    return { type: match[2] ? "archive" : "board", project };
  } catch {
    return { type: "missing" };
  }
}

export function routeHref(route: WorkspaceRoute): string {
  switch (route.type) {
    case "board": return boardHref(route.project);
    case "archive": return archiveHref(route.project);
    case "card": return cardHref(route.project, route.cardId);
    case "needs": return "/needs";
    case "changelog": return "/changelog";
    default: return "/";
  }
}

export function followWorkspaceLink(event: MouseEvent<HTMLAnchorElement>, navigate: () => void): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate();
}
