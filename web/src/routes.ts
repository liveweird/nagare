import type { MouseEvent } from "react";

export type CardLocation = "board" | "archive";

export type WorkspaceRoute =
  | { type: "home" | "missing" | "needs" | "changelog" }
  | { type: "board"; project: string; lane?: string }
  | { type: "archive"; project: string }
  | { type: "card"; project: string; cardId: string; location?: CardLocation; lane?: string };

export function boardHref(project: string): string {
  return `/boards/${encodeURIComponent(project)}`;
}

export function archiveHref(project: string): string {
  return `${boardHref(project)}/archive`;
}

export function laneHref(project: string, lane: string): string {
  // Browsers resolve dot segments before the route parser can decode them.
  const segment = lane === "." || lane === ".." ? `~${lane}` : encodeURIComponent(lane).replace(/^~/, "%7E");
  return `${boardHref(project)}/lanes/${segment}`;
}

export function cardHref(project: string, cardId: string, lane?: string): string {
  const board = lane === undefined ? boardHref(project) : laneHref(project, lane);
  return `${board}/cards/${encodeURIComponent(cardId)}`;
}

export function readWorkspaceRoute(pathname: string): WorkspaceRoute {
  if (pathname === "/") return { type: "home" };
  if (pathname === "/needs") return { type: "needs" };
  if (pathname === "/changelog") return { type: "changelog" };
  const match = /^\/boards\/([^/]+)(?:\/(archive)|(?:\/lanes\/([^/]+))?(?:\/cards\/([^/]+))?)\/?$/.exec(pathname);
  if (!match) return { type: "missing" };
  try {
    const project = decodeURIComponent(match[1]);
    if (match[2]) return { type: "archive", project };
    const segment = match[3];
    const lane = segment === "~." || segment === "~.." ? segment.slice(1) : segment && decodeURIComponent(segment);
    if (match[4]) return { type: "card", project, cardId: decodeURIComponent(match[4]), ...(lane === undefined ? {} : { lane }) };
    return { type: "board", project, ...(lane === undefined ? {} : { lane }) };
  } catch {
    return { type: "missing" };
  }
}

export function routeHref(route: WorkspaceRoute): string {
  switch (route.type) {
    case "board": return route.lane === undefined ? boardHref(route.project) : laneHref(route.project, route.lane);
    case "archive": return archiveHref(route.project);
    case "card": return cardHref(route.project, route.cardId, route.lane);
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
