import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { AgentActivityDetails, CardAgentActivity } from "./AgentActivity";
import { ApiError, connectBrowserSession, disconnectBrowserSession, NagareApi, type BoardAccess, type BoardEvent } from "./api";
import { readAppearance, saveAppearance, type Appearance } from "./appearance";
import { BoardGrid } from "./BoardGrid";
import { BoardSearchPanel } from "./BoardSearchPanel";
import { BoardToolbar } from "./BoardToolbar";
import { boardCutoff, boardFilterCount, boardTagChoices, EMPTY_BOARD_FILTERS, filterBoardCards, type BoardFilters } from "./boardFilters";
import { RelationshipLegend, useRelationshipLines } from "./RelationshipLines";
import { CardWorkflows } from "./CardWorkflows";
import { CardDependencies } from "./CardDependencies";
import { CardStatusHistory } from "./CardStatusHistory";
import { ConnectionStatus } from "./ConnectionStatus";
import { AttentionIcon, ChevronIcon, CommentIcon, CopyLinkIcon, EditIcon, FocusIcon, HistoryIcon, MenuIcon, MoveIcon, NotesIcon, PlusIcon, QuestionIcon, SaveIcon, UserIcon } from "./icons";
import { Logo } from "./logo";
import { ProjectAgentTokens } from "./ProjectAgentTokens";
import { ProjectTools } from "./ProjectTools";
import { archiveHref, boardHref, cardHref, followWorkspaceLink, readWorkspaceRoute, routeHref, type CardLocation, type WorkspaceRoute } from "./routes";
import { StructuredImporter } from "./StructuredImporter";
import { TaskDetailsFrame } from "./TaskDetailsFrame";
import { compactAge } from "./time";
import { STATUSES, STATUS_LABEL, type Board, type Card, type CardComment, type ImportCandidate, type ImportPreview, type ImportSkip, type Project, type Status } from "./types";
import "./card-move.css";

type View = { type: "needs" } | { type: "board"; project: string; lane?: string } | { type: "archive"; project: string } | { type: "changelog" };
type BoardRead = { received: boolean; error?: string; retrying?: boolean };

const EMPTY_BOARD: Board = { cards: [] };
const PENDING_BOARD: BoardRead = { received: false };
const NARROW_NAVIGATION = "(max-width: 680px)";
const CLOSED_BOARD_SEARCH = { open: false, filters: EMPTY_BOARD_FILTERS };

function cardListRoute(project: string, location: CardLocation, lane?: string): WorkspaceRoute {
  return location === "archive" ? { type: "archive", project } : { type: "board", project, lane };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function cardDescription(card: Card): string {
  return card.description ?? "";
}

function cardTags(card: Card): string[] {
  return card.tags ?? [];
}

function cardCommentCount(card: Card): number {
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

function parseTags(value: string): { tags?: string[]; error?: string } {
  const tags = value.split(/\r\n?|\n/).map((tag) => tag.trim()).filter(Boolean);
  if (tags.length > 10) return { error: "Use no more than 10 tags." };
  if (tags.some((tag) => Array.from(tag).length > 40)) return { error: "Each tag can contain up to 40 characters." };
  if (new Set(tags).size !== tags.length) return { error: "Each tag must be unique." };
  return { tags };
}

function commentTime(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toLocaleString() : value;
}

const IMPORT_SKIP_LABEL: Record<ImportSkip["reason"], string> = {
  completed: "Completed task",
  "code-block": "Inside a code block",
  "not-a-task": "Not a task",
  "invalid-title": "Invalid title",
  "invalid-lane": "Invalid lane",
  "malformed-checkbox": "Malformed checkbox",
  "duplicate-source": "Duplicate in this source",
  "already-active": "Already active",
};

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

export function reconcileBoard(current: Board, incoming: Board, preserveLocal: boolean): Board {
  const localCards = new Map(current.cards.map((card) => [card.id, card]));
  const cards = new Map(incoming.cards.map((card) => {
    const local = localCards.get(card.id);
    if (!local) return [card.id, { ...card, commentCount: cardCommentCount(card) }] as const;
    const winner = preserveLocal && local.version > card.version ? local : card;
    return [card.id, {
      ...mergeCommentMetadata(winner, local, card),
      agentRun: card.agentRun,
      agentUsage: card.agentUsage,
      agentUsageByClient: card.agentUsageByClient,
    }] as const;
  }));
  if (!preserveLocal) return { cards: Array.from(cards.values()), ...(incoming.lanes ? { lanes: incoming.lanes } : {}) };
  for (const card of current.cards) {
    if (!cards.has(card.id)) cards.set(card.id, card);
  }
  const lanes = incoming.lanes ?? current.lanes;
  return { cards: Array.from(cards.values()), ...(lanes ? { lanes } : {}) };
}

export function orderedBoardLanes(board: Board): string[] {
  const actual = new Set(board.cards.map((card) => card.lane));
  const ordered = (board.lanes ?? []).filter((lane, index, lanes) => actual.has(lane) && lanes.indexOf(lane) === index);
  const listed = new Set(ordered);
  const unlisted = Array.from(actual).filter((lane) => !listed.has(lane)).sort((left, right) => left.localeCompare(right));
  return [...ordered, ...unlisted];
}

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

function useWorkspace(api: NagareApi | null) {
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

const TICKET_FRAGMENT = "#nagare-ticket=";
const BROWSER_PROOF_KEY = "nagare.browser-proof";
const BROWSER_SIGN_IN_LOCK = "nagare.browser-sign-in";
const LOCAL_CREDENTIAL = /^[0-9a-f]{64}$/;

type OwnerConnection = { status: "checking" }
  | { status: "connected"; access: BoardAccess }
  | { status: "disconnected"; error?: string };

async function localOwnerConnection(): Promise<OwnerConnection> {
  let ticket: string | undefined;
  if (window.location.hash.startsWith(TICKET_FRAGMENT)) {
    const url = new URL(window.location.href);
    ticket = url.hash.slice(TICKET_FRAGMENT.length);
    url.hash = "";
    window.history.replaceState(window.history.state, "", url);
    if (!LOCAL_CREDENTIAL.test(ticket)) {
      return { status: "disconnected", error: "This sign-in link is invalid. Run make open again." };
    }
  }

  // Sign-in tabs share both the stored proof and the cookie set by redemption.
  if (ticket !== undefined && navigator.locks) {
    return navigator.locks.request(BROWSER_SIGN_IN_LOCK, () => connectLocalBrowser(ticket));
  }
  return connectLocalBrowser(ticket);
}

async function connectLocalBrowser(ticket?: string): Promise<OwnerConnection> {
  let browserProof: string | null;
  try {
    browserProof = window.localStorage.getItem(BROWSER_PROOF_KEY);
    if (browserProof === null || !LOCAL_CREDENTIAL.test(browserProof)) {
      if (ticket === undefined) return { status: "disconnected" };
      browserProof = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      window.localStorage.setItem(BROWSER_PROOF_KEY, browserProof);
    }
  } catch {
    return ticket === undefined ? { status: "disconnected" }
      : { status: "disconnected", error: "Allow browser site data for Nagare, then run make open again." };
  }

  if (await connectBrowserSession(browserProof, ticket).catch(() => false)) {
    return { status: "connected", access: { browserProof } };
  }
  return ticket === undefined ? { status: "disconnected" }
    : { status: "disconnected", error: "Could not use this sign-in link. Run make open again for a new link." };
}

export function App() {
  const [connection, setConnection] = useState<OwnerConnection>({ status: "checking" });
  const [draftToken, setDraftToken] = useState("");
  const initialConnection = useRef<Promise<OwnerConnection> | null>(null);

  useLayoutEffect(() => {
    let active = true;
    let latest: Promise<OwnerConnection>;
    const connect = (attempt: Promise<OwnerConnection>) => {
      latest = attempt;
      void attempt.catch((): OwnerConnection => ({ status: "disconnected", error: "Could not open the sign-in link. Run make open again." }))
        .then((result) => { if (active && latest === attempt) setConnection(result); });
    };
    // StrictMode can restart the effect after the fragment has been removed. Redeem it once.
    initialConnection.current ??= localOwnerConnection();
    connect(initialConnection.current);
    const reopen = () => {
      if (!window.location.hash.startsWith(TICKET_FRAGMENT)) return;
      setConnection({ status: "checking" });
      connect(localOwnerConnection());
    };
    window.addEventListener("hashchange", reopen);
    return () => { active = false; window.removeEventListener("hashchange", reopen); };
  }, []);

  const disconnect = useCallback(() => {
    setConnection({ status: "disconnected" });
    setDraftToken("");
  }, []);
  const invalidate = useCallback((message: string) => {
    setConnection({ status: "disconnected", error: message });
  }, []);

  if (connection.status === "checking") return <Connecting />;
  if (connection.status === "connected") {
    return (
      <WorkspaceApp
        key={typeof connection.access === "string" ? "bearer" : "browser"}
        access={connection.access}
        onDisconnect={disconnect}
        onInvalid={invalidate}
      />
    );
  }

  return (
    <main className="connect-page">
      <section className="connect-panel" aria-labelledby="connect-title">
        <div className="connect-brand"><Logo size={42} /><span>Nagare</span></div>
        <h1 id="connect-title">Keep the work moving</h1>
        <p>Run <code>make open</code> on this machine to sign in, or use your owner token.</p>
        <form onSubmit={(event) => {
          event.preventDefault();
          if (draftToken.trim()) setConnection({ status: "connected", access: draftToken.trim() });
        }}>
          <label htmlFor="owner-token">Owner token</label>
          <input id="owner-token" type="password" autoComplete="current-password" value={draftToken} onChange={(event) => setDraftToken(event.currentTarget.value)} required autoFocus />
          <button type="submit" className="primary-button">Open Nagare</button>
        </form>
        {connection.error && <p className="form-error" role="alert">{connection.error}</p>}
        <p className="privacy-note">The token stays in this browser tab.</p>
      </section>
    </main>
  );
}

function Connecting() {
  return (
    <main className="connect-page">
      <section className="connect-panel" aria-label="Connecting to Nagare">
        <div className="connect-brand"><Logo size={42} /><span>Nagare</span></div>
        <p role="status">Checking owner access…</p>
      </section>
    </main>
  );
}

function WorkspaceApp({ access, onDisconnect, onInvalid }: { access: BoardAccess; onDisconnect: () => void; onInvalid: (message: string) => void }) {
  const [railOpen, setRailOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [narrowNavigation, setNarrowNavigation] = useState(() => window.matchMedia(NARROW_NAVIGATION).matches);
  const navigationTrigger = useRef<HTMLButtonElement>(null);
  const navigationClose = useRef<HTMLButtonElement>(null);
  const previouslyModalNavigation = useRef(false);
  const modalNavigation = drawerOpen && narrowNavigation;
  const navigationExpanded = narrowNavigation ? modalNavigation : railOpen;
  const [route, setRoute] = useState(() => readWorkspaceRoute(window.location.pathname));
  const [cardReadError, setCardReadError] = useState<{ route: WorkspaceRoute; message: string } | null>(null);
  const [agentTokensProject, setAgentTokensProject] = useState<Project | null>(null);
  const [projectToolsProject, setProjectToolsProject] = useState<Project | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState(false);
  const api = useMemo(() => new NagareApi(access), [access]);
  const workspace = useWorkspace(api);
  const routeRef = useRef(route);
  const pendingDetailClose = useRef(false);
  const previouslyVisibleCard = useRef<WorkspaceRoute | null>(null);
  const projectsRef = useRef(workspace.projects);
  routeRef.current = route;
  projectsRef.current = workspace.projects;

  const routeProject = "project" in route ? route.project : null;
  const cardId = route.type === "card" ? route.cardId : null;
  const activeCard = routeProject && cardId ? workspace.boards[routeProject]?.cards.find((card) => card.id === cardId) : undefined;
  const archivedCard = routeProject && cardId ? workspace.archives[routeProject]?.cards.find((card) => card.id === cardId) : undefined;
  const storedLocation = activeCard && (!archivedCard || activeCard.version >= archivedCard.version) ? "board" : archivedCard ? "archive" : undefined;
  const location = route.type === "card" ? route.location ?? storedLocation : route.type;
  const routeLane = "lane" in route ? route.lane : undefined;
  const view: View = routeProject && location === "board" ? { type: "board", project: routeProject, lane: routeLane }
    : routeProject && location === "archive" ? { type: "archive", project: routeProject }
    : route.type === "changelog" ? { type: "changelog" } : { type: "needs" };
  const viewRef = useRef(view);
  const ownerMenu = useRef<HTMLDetailsElement>(null);
  const ownerMenuTrigger = useRef<HTMLElement>(null);
  const projectToolsTrigger = useRef<HTMLButtonElement | null>(null);
  viewRef.current = view;

  useLayoutEffect(() => {
    const narrow = window.matchMedia(NARROW_NAVIGATION);
    const update = () => {
      setNarrowNavigation(narrow.matches);
      if (!narrow.matches) setDrawerOpen(false);
    };
    narrow.addEventListener("change", update);
    update();
    return () => narrow.removeEventListener("change", update);
  }, []);

  useLayoutEffect(() => {
    if (modalNavigation) navigationClose.current?.focus({ preventScroll: true });
    else if (previouslyModalNavigation.current) navigationTrigger.current?.focus({ preventScroll: true });
    previouslyModalNavigation.current = modalNavigation;
  }, [modalNavigation]);

  useEffect(() => {
    if (!modalNavigation) return;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setDrawerOpen(false);
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [modalNavigation]);

  const resetNavigationControls = useCallback(() => {
    setRailOpen(false);
    setDrawerOpen(false);
    setAgentTokensProject(null);
    setProjectToolsProject(null);
  }, []);
  const navigate = useCallback((next: WorkspaceRoute, replace = false) => {
    pendingDetailClose.current = false;
    const href = routeHref(next);
    const previous = routeRef.current;
    const pathChanged = window.location.pathname !== href;
    const returnHref = next.type === "card" && (previous.type === "board" || previous.type === "archive") &&
      previous.project === next.project && previous.type === next.location ? routeHref(previous) : undefined;
    if (pathChanged && !replace) window.history.pushState({ nagareReturnHref: returnHref }, "", href);
    else if (pathChanged || window.location.search || window.location.hash) window.history.replaceState(null, "", href);
    routeRef.current = next;
    setRoute(next);
    resetNavigationControls();
  }, [resetNavigationControls]);

  useEffect(() => {
    const restoreRoute = () => {
      pendingDetailClose.current = false;
      const restored = readWorkspaceRoute(window.location.pathname);
      routeRef.current = restored;
      setRoute(restored);
      resetNavigationControls();
    };
    window.addEventListener("popstate", restoreRoute);
    return () => window.removeEventListener("popstate", restoreRoute);
  }, [resetNavigationControls]);

  useEffect(() => {
    let active = true;
    void workspace.loadProjects().then(() => {
      if (!active) return;
      setAuthenticated(true);
    }).catch((error) => { if (active) onInvalid(errorMessage(error)); });
    return () => { active = false; };
  // The workspace callbacks only change when the API identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const firstProject = workspace.projects[0]?.slug;
  useEffect(() => {
    if (authenticated && route.type === "home" && firstProject) navigate({ type: "board", project: firstProject }, true);
  }, [authenticated, route.type, firstProject, navigate]);

  const projectAvailable = workspace.projects.some((project) => project.slug === routeProject);
  useEffect(() => {
    if (!authenticated || !routeProject || !projectAvailable) return;
    if (location === "board" || location === "archive") void workspace.loadBoard(routeProject);
    if (location === "archive") void workspace.loadArchive(routeProject);
  }, [authenticated, routeProject, projectAvailable, location, workspace.loadBoard, workspace.loadArchive]);

  useEffect(() => {
    if (authenticated && route.type === "needs") void workspace.loadAllBoards(projectsRef.current);
  }, [authenticated, route.type, workspace.loadAllBoards]);

  useEffect(() => {
    if (!authenticated || !projectAvailable || route.type !== "card" || route.location) return;
    const resolveLocation = (resolvedLocation: CardLocation) => {
      if (routeRef.current !== route) return;
      if (resolvedLocation === "archive" && route.lane !== undefined) {
        navigate({ ...route, location: "archive", lane: undefined }, true);
        return;
      }
      const resolved = { ...route, location: resolvedLocation };
      routeRef.current = resolved;
      setDrawerOpen(false);
      setRoute(resolved);
    };
    if (storedLocation) { resolveLocation(storedLocation); return; }
    const controller = new AbortController();
    void api.getCard(route.project, route.cardId, controller.signal).then((card) => {
      if (controller.signal.aborted || routeRef.current !== route) return;
      workspace.storeLinkedCard(route.project, card);
      resolveLocation(card.archivedAt ? "archive" : "board");
    }).catch((error) => {
      if (controller.signal.aborted || routeRef.current !== route) return;
      if (error instanceof ApiError && error.status === 401) { onInvalid(error.message); return; }
      const message = error instanceof ApiError && (error.status === 404 || error.status === 403)
        ? "This card could not be found in this board." : errorMessage(error);
      setCardReadError({ route, message });
    });
    return () => controller.abort();
  }, [api, authenticated, navigate, projectAvailable, route, storedLocation, onInvalid, workspace.storeLinkedCard]);

  const selectedCard = route.type === "card" && location ? (location === "archive" ? archivedCard : activeCard) ?? null : null;
  useEffect(() => {
    if (selectedCard) previouslyVisibleCard.current = route;
    else if (route.type === "card" && route.location && previouslyVisibleCard.current === route) {
      navigate(cardListRoute(route.project, route.location, route.lane), true);
    }
  }, [navigate, route, selectedCard]);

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

  const selectProject = (project: string) => navigate({ type: "board", project });
  const openLane = (project: string, lane: string) => navigate({ type: "board", project, lane });
  const openArchive = (project: string) => navigate({ type: "archive", project });
  const openCard = (project: string, cardId: string, cardLocation?: CardLocation) => {
    const current = routeRef.current;
    const lane = cardLocation !== "archive" && "lane" in current && current.project === project ? current.lane : undefined;
    navigate({ type: "card", project, cardId, location: cardLocation, lane });
  };
  const closeCard = (project: string, cardLocation: CardLocation, removedCardId?: string) => {
    const current = routeRef.current;
    if (current.type !== "card" || current.project !== project || current.location !== cardLocation ||
        (removedCardId !== undefined && current.cardId !== removedCardId)) return;
    const destination = cardListRoute(project, cardLocation, current.lane);
    if (removedCardId === undefined && window.history.state?.nagareReturnHref === routeHref(destination)) {
      if (pendingDetailClose.current) return;
      pendingDetailClose.current = true;
      window.history.back();
    } else navigate(destination, true);
  };

  const disconnect = async () => {
    if (typeof access === "string") { onDisconnect(); return; }
    setDisconnecting(true);
    setDisconnectError(false);
    try {
      await disconnectBrowserSession(access.browserProof);
    } catch {
      setDisconnecting(false);
      setDisconnectError(true);
      return;
    }
    onDisconnect();
  };

  if (!authenticated) return <Connecting />;

  const currentBoard = view.type === "board" ? workspace.boards[view.project] ?? EMPTY_BOARD : EMPTY_BOARD;
  const currentBoardRead = view.type === "board" ? workspace.boardReads[view.project] ?? PENDING_BOARD : PENDING_BOARD;
  const currentArchive = view.type === "archive" ? workspace.archives[view.project] ?? EMPTY_BOARD : EMPTY_BOARD;
  const currentProject = workspace.projects.find((project) => project.slug === routeProject);
  const routeError = route.type === "missing" ? "This Nagare page could not be found."
    : routeProject && !currentProject ? "This board is unavailable."
    : cardReadError?.route === route ? cardReadError.message : null;
  const loadingCard = route.type === "card" && !location && !routeError;
  const openRequests = Object.values(workspace.boards).flatMap((board) => board.cards).filter((card) => card.attention).length;

  return (
    <div className="app-shell" data-rail-open={railOpen || undefined}>
      <a className="skip-link" href="#workspace" inert={modalNavigation}>Skip to board</a>
      <header className="topbar" inert={modalNavigation}>
        <button ref={navigationTrigger} className="icon-button" aria-label={navigationExpanded ? "Collapse navigation" : "Expand navigation"} aria-controls="nagare-navigation" aria-expanded={navigationExpanded}
          aria-haspopup={narrowNavigation ? "dialog" : undefined}
          onClick={() => narrowNavigation ? setDrawerOpen((open) => !open) : setRailOpen((open) => !open)}><MenuIcon /></button>
        <div className="brand"><Logo size={26} /><strong>Nagare</strong></div>
        <div className="topbar-context">
          {currentProject ? <><span className="context-divider" /> <span>{currentProject.name}</span></> : null}
        </div>
        <div className="topbar-actions">
          <ConnectionStatus />
          <details ref={ownerMenu} className="account-menu">
            <summary ref={ownerMenuTrigger} aria-label="Owner details"><UserIcon /><span>Owner</span></summary>
            <div className="account-popover">
              <strong>Local owner</strong>
              <span>Connected to this Nagare instance</span>
              <AppearanceControl />
              {view.type === "board" && currentProject && <button onClick={() => {
                ownerMenu.current?.removeAttribute("open");
                setAgentTokensProject(currentProject);
              }}>Agent tokens</button>}
              <button disabled={disconnecting} onClick={() => void disconnect()}>{disconnecting ? "Disconnecting…" : "Disconnect"}</button>
              {disconnectError && <span className="form-error" role="alert">Could not disconnect. Try again.</span>}
            </div>
          </details>
        </div>
      </header>

      <div id="nagare-navigation" className="project-navigation" role={modalNavigation ? "dialog" : undefined}
        aria-modal={modalNavigation || undefined} aria-label={modalNavigation ? "Navigation" : undefined}>
        <nav className="project-rail" aria-label="Nagare navigation">
          <button ref={navigationClose} type="button" className="rail-close close-button" aria-label="Close navigation" onClick={() => setDrawerOpen(false)}>×</button>
          <button className={route.type === "needs" ? "rail-link active" : "rail-link"} onClick={() => navigate({ type: "needs" })} aria-label={openRequests ? `Needs you, ${openRequests} open requests` : "Needs you"} title="Needs you" aria-current={route.type === "needs" ? "page" : undefined}>
            <AttentionIcon /><span>Needs you</span>
            {openRequests > 0 && <span className="rail-count" aria-hidden="true">{openRequests}</span>}
          </button>
          <div className="rail-projects" aria-label="Projects">
            {workspace.projects.map((project) => (
              <a key={project.slug} href={boardHref(project.slug)} className={routeProject === project.slug ? "project-link active" : "project-link"} onClick={(event) => followWorkspaceLink(event, () => selectProject(project.slug))} aria-label={project.name} aria-current={routeProject === project.slug ? "location" : undefined} title={project.name}>
                <span className="project-monogram">{project.name.slice(0, 1).toUpperCase()}</span><span>{project.name}</span>
              </a>
            ))}
          </div>
          <ProjectCreator api={api} onCreated={async (project) => { await workspace.loadProjects(); selectProject(project.slug); }} />
          <button className={view.type === "changelog" ? "rail-link active changelog-link" : "rail-link changelog-link"} onClick={() => navigate({ type: "changelog" })} aria-label="Changelog" title="Changelog">
            <HistoryIcon /><span>Changelog</span>
          </button>
        </nav>
        {modalNavigation && <div className="rail-scrim" aria-hidden="true" onClick={() => setDrawerOpen(false)} />}
      </div>

      <main id="workspace" className="workspace" tabIndex={-1} inert={modalNavigation}>
        {workspace.error && <div className="error-banner" role="alert"><span>{workspace.error}</span><button onClick={() => workspace.setError(null)}>Dismiss</button></div>}
        {routeError && <section className="empty-state" role="status">
          <h1>{routeError}</h1>
          {currentProject && <a href={boardHref(currentProject.slug)} onClick={(event) => followWorkspaceLink(event, () => selectProject(currentProject.slug))}>Back to board</a>}
        </section>}
        {loadingCard && <div className="loading-state" role="status">Loading card…</div>}
        {view.type === "needs" && !routeError && !loadingCard && <NeedsYou projects={workspace.projects} boards={workspace.boards}
          boardReads={workspace.boardReads} onRetry={(projects) => void workspace.loadAllBoards(projects)}
          onOpen={(project, card) => openCard(project, card.id, "board")} />}
        {view.type === "changelog" && <Changelog />}
        {view.type === "board" && currentProject && (
          <BoardView
            api={api}
            project={currentProject}
            board={currentBoard}
            boardRead={currentBoardRead}
            focusLane={view.lane}
            selectedCard={selectedCard}
            suspendCardModal={agentTokensProject !== null || projectToolsProject !== null}
            onSelect={(card) => openCard(currentProject.slug, card.id, "board")}
            onCloseDetails={() => closeCard(currentProject.slug, "board")}
            onOpenLane={(lane) => openLane(currentProject.slug, lane)}
            onShowAllLanes={() => selectProject(currentProject.slug)}
            onOpenArchive={() => openArchive(currentProject.slug)}
            onOpenTools={(trigger) => { projectToolsTrigger.current = trigger; setProjectToolsProject(currentProject); }}
            onImportCommitted={() => workspace.loadBoard(currentProject.slug)}
            onCardAdded={(card) => { workspace.storeCreatedCard(currentProject.slug, card); void workspace.loadBoard(currentProject.slug); }}
            onCardUpdated={(card) => { workspace.storeUpdatedCard(currentProject.slug, card); void workspace.loadBoard(currentProject.slug); }}
            onCardArchived={(card) => {
              workspace.invalidateMembershipReads(currentProject.slug);
              closeCard(currentProject.slug, "board", card.id);
              void Promise.all([workspace.loadBoard(currentProject.slug), workspace.loadArchive(currentProject.slug)]);
            }}
            onError={(error) => workspace.setError(errorMessage(error))}
          />
        )}
        {view.type === "archive" && currentProject && (
          <ArchiveView
            api={api}
            project={currentProject}
            archive={currentArchive}
            activeBoard={workspace.boards[currentProject.slug] ?? EMPTY_BOARD}
            loading={workspace.archiveLoading[currentProject.slug] ?? false}
            selectedCard={selectedCard}
            onSelect={(card) => openCard(currentProject.slug, card.id, "archive")}
            onCloseDetails={() => closeCard(currentProject.slug, "archive")}
            onBack={() => selectProject(currentProject.slug)}
            onOpenActive={(card) => openCard(currentProject.slug, card.id, "board")}
            onCardRestored={(card) => {
              workspace.invalidateMembershipReads(currentProject.slug);
              closeCard(currentProject.slug, "archive", card.id);
              void Promise.all([workspace.loadBoard(currentProject.slug), workspace.loadArchive(currentProject.slug)]);
            }}
          />
        )}
        {workspace.loading && workspace.projects.length === 0 && <div className="loading-state" role="status">Loading projects…</div>}
      </main>
      {agentTokensProject && <ProjectAgentTokens key={agentTokensProject.slug} api={api} project={agentTokensProject} onClose={() => {
        setAgentTokensProject(null);
        window.setTimeout(() => ownerMenuTrigger.current?.focus(), 0);
      }} />}
      {projectToolsProject && <ProjectTools key={projectToolsProject.slug} api={api} project={projectToolsProject}
        cards={workspace.boards[projectToolsProject.slug]?.cards ?? []}
        onClose={() => { setProjectToolsProject(null); window.setTimeout(() => projectToolsTrigger.current?.focus(), 0); }}
        onOpenCard={(cardId) => openCard(projectToolsProject.slug, cardId)}
        onBoardChanged={() => void workspace.loadBoard(projectToolsProject.slug)} />}
    </div>
  );
}

function AppearanceControl() {
  const id = useId();
  const [appearance, setAppearance] = useState<Appearance>(readAppearance);
  return (
    <label className="appearance-control" htmlFor={id}>
      Appearance
      <select id={id} value={appearance} onChange={(event) => {
        const next = event.currentTarget.value as Appearance;
        setAppearance(next);
        saveAppearance(next);
      }}>
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}

function ProjectCreator({ api, onCreated }: { api: NagareApi; onCreated: (project: Project) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const project = await api.createProject({ name: name.trim(), slug: slug.trim() });
      setName(""); setSlug(""); setOpen(false); onCreated(project);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };
  return open ? (
    <form className="rail-create-form" onSubmit={(event) => void submit(event)}>
      <label>Name<input autoFocus value={name} onChange={(event) => { setName(event.currentTarget.value); if (!slug) setSlug(event.currentTarget.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")); }} required /></label>
      <label>Slug<input value={slug} onChange={(event) => setSlug(event.currentTarget.value)} pattern="[a-z0-9-]+" required /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div><button type="submit">Create</button><button type="button" onClick={() => { setError(null); setOpen(false); }}>Cancel</button></div>
    </form>
  ) : <button className="rail-link new-project" onClick={() => setOpen(true)} aria-label="New project" title="New project"><PlusIcon /><span>New project</span></button>;
}

function NeedsYou({ projects, boards, boardReads, onRetry, onOpen }: {
  projects: Project[]; boards: Record<string, Board>; boardReads: Record<string, BoardRead>;
  onRetry: (projects: Project[]) => void; onOpen: (project: string, card: Card) => void;
}) {
  const cards = projects.flatMap((project) => (boards[project.slug]?.cards ?? []).filter((card) => card.attention).map((card) => ({ project, card })));
  const failedBoards = projects.filter((project) => boardReads[project.slug]?.error);
  const retryableBoards = failedBoards.filter((project) => !boardReads[project.slug]?.retrying);
  const loading = projects.some((project) => !boardReads[project.slug]?.received && !boardReads[project.slug]?.error);
  return (
    <section className="needs-view">
      <header className="page-heading"><div><h1>Needs you</h1><p>Questions and blockers across every project.</p></div><span className="heading-count">{cards.length}</span></header>
      {failedBoards.length > 0 && <div className="error-banner">
        <span role="alert">Could not load every board. Some questions may be missing.</span>
        <button type="button" aria-disabled={retryableBoards.length === 0} onClick={() => {
          if (retryableBoards.length > 0) onRetry(retryableBoards);
        }}>Retry failed boards</button>
      </div>}
      {loading && <p className="loading-state" role="status">Loading questions and blockers…</p>}
      {cards.length === 0 && !loading && failedBoards.length === 0 &&
        <div className="empty-state"><AttentionIcon /><h2>The current is clear</h2><p>No work is waiting for your attention.</p></div>}
      {cards.length > 0 && (
        <div className="attention-list">
          {cards.map(({ project, card }) => (
            <article key={`${project.slug}-${card.id}`} className={card.attention?.blocking ? "attention-item blocking" : "attention-item"}>
              <header><span>{project.name}</span><span>{STATUS_LABEL[card.status]}</span>{card.attention?.blocking && <strong>Blocking</strong>}</header>
              <h2><button onClick={() => onOpen(project.slug, card)}>{card.title}</button></h2>
              <p>{card.attention?.question}</p>
              <footer><span>Asked by {card.attention?.requestedBy}</span><button onClick={() => onOpen(project.slug, card)}>Open card <ChevronIcon /></button></footer>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function BoardView({ api, project, board, boardRead, focusLane, selectedCard, suspendCardModal, onSelect, onCloseDetails, onOpenLane, onShowAllLanes,
  onOpenArchive, onOpenTools, onImportCommitted, onCardAdded, onCardUpdated, onCardArchived, onError }: {
  api: NagareApi; project: Project; board: Board; boardRead: BoardRead; focusLane?: string; selectedCard: Card | null; suspendCardModal: boolean;
  onSelect: (card: Card) => void; onCloseDetails: () => void; onOpenLane: (lane: string) => void; onShowAllLanes: () => void;
  onOpenArchive: () => void; onOpenTools: (trigger: HTMLButtonElement) => void; onImportCommitted: () => Promise<void>;
  onCardAdded: (card: Card) => void; onCardUpdated: (card: Card) => void; onCardArchived: (card: Card) => void; onError: (error: unknown) => void;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState<"markdown" | "json" | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [groupByLane, setGroupByLane] = useState(true);
  const [projectSearch, setProjectSearch] = useState(new Map<string, { open: boolean; filters: BoardFilters }>());
  const [filterTime, setFilterTime] = useState(Date.now);
  const searchId = useId();
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const searchTitle = useRef<HTMLInputElement>(null);
  const focusSearchTitle = useRef(false);
  const [feedbackMove, setFeedbackMove] = useState<{ project: string; cardId: string } | null>(null);
  const lines = useRelationshipLines();
  const layout = useRef<HTMLElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const transferTrigger = useRef<HTMLElement>(null);
  const laneViewControl = useRef<HTMLElement>(null);
  const pendingLaneFocus = useRef(false);
  const restoreImportFocus = useRef(false);
  const cardTriggers = useRef(new Map<string, HTMLAnchorElement>());
  const pendingCardFocus = useRef<string | null>(null);
  const lastSelectedCard = useRef<string | null>(null);
  const pendingMembershipRemoval = useRef<string | null>(null);
  const pendingDragMoves = useRef(new Set<string>());
  const selectedCardId = useRef<string | null>(selectedCard?.id ?? null);
  selectedCardId.current = selectedCard?.id ?? null;
  const lanes = useMemo(() => orderedBoardLanes(board), [board]);
  const cardCount = focusLane === undefined ? board.cards.length : board.cards.filter((card) => card.lane === focusLane).length;
  const search = projectSearch.get(project.slug) ?? CLOSED_BOARD_SEARCH;
  const cutoff = boardCutoff(search.filters, filterTime);
  const filterCount = boardFilterCount(search.filters, cutoff);
  const matchingCards = useMemo(() => filterCount ? filterBoardCards(board.cards, search.filters, cutoff) : undefined,
    [board.cards, search.filters, cutoff, filterCount]);
  const matchingCount = focusLane === undefined ? matchingCards?.length : matchingCards?.filter((card) => card.lane === focusLane).length;
  const tagChoices = useMemo(() => boardTagChoices(board.cards), [board.cards]);
  const timeFilterActive = cutoff !== null;
  useEffect(() => {
    if (!timeFilterActive) return;
    const timer = window.setInterval(() => setFilterTime(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [timeFilterActive]);
  useLayoutEffect(() => {
    if (!search.open || !focusSearchTitle.current) return;
    focusSearchTitle.current = false;
    searchTitle.current?.focus();
  }, [search.open]);
  const updateSearch = (next: typeof CLOSED_BOARD_SEARCH) => {
    setProjectSearch((current) => new Map(current).set(project.slug, next));
    setFilterTime(Date.now());
  };
  useEffect(() => { setShowCreate(false); setShowImport(null); }, [project.slug, focusLane]);
  const downloadExport = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const payload = await api.exportProject(project.slug);
      const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${project.slug}-export.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) { onError(reason); }
    finally { setExportBusy(false); }
  };
  useEffect(() => {
    if (showImport || !restoreImportFocus.current) return;
    restoreImportFocus.current = false;
    if (document.activeElement === document.body) transferTrigger.current?.focus();
  }, [showImport]);
  useLayoutEffect(() => {
    if (pendingLaneFocus.current) {
      pendingLaneFocus.current = false;
      pendingCardFocus.current = null;
      lastSelectedCard.current = null;
      pendingMembershipRemoval.current = null;
      laneViewControl.current?.focus({ preventScroll: true });
      return;
    }
    if (selectedCard) {
      lastSelectedCard.current = selectedCard.id;
      return;
    }
    const previous = pendingCardFocus.current ?? lastSelectedCard.current;
    if (!previous) return;
    const trigger = cardTriggers.current.get(previous);
    trigger?.focus();
    if (document.activeElement === trigger && pendingMembershipRemoval.current === previous) return;
    if (document.activeElement !== trigger) layout.current?.querySelector<HTMLElement>(".board-scroll")?.focus();
    pendingCardFocus.current = null;
    lastSelectedCard.current = null;
    pendingMembershipRemoval.current = null;
  }, [board.cards, focusLane, selectedCard]);
  const closeDetails = () => {
    pendingCardFocus.current = selectedCard?.id ?? null;
    onCloseDetails();
  };
  const clearFeedbackMove = useCallback(() => setFeedbackMove(null), []);
  const updateDraggedCard = async (card: Card, write: () => Promise<Card>, reconcileRanks = false) => {
    const key = `${project.slug}:${card.id}`;
    if (pendingDragMoves.current.has(key)) return;
    pendingDragMoves.current.add(key);
    try {
      const saved = await write();
      // Reordering can update neighboring ranks without changing their versions.
      if (reconcileRanks) await onImportCommitted();
      else onCardUpdated(saved);
    } catch (error) {
      if (reconcileRanks && error instanceof ApiError && error.status === 409) await onImportCommitted();
      onError(error);
    } finally { pendingDragMoves.current.delete(key); }
  };
  const moveDraggedCard = (card: Card, status: Status) => {
    if (card.status === "feedback" && status === "ready") {
      setFeedbackMove({ project: project.slug, cardId: card.id });
      if (selectedCard?.id !== card.id) onSelect(card);
      return;
    }
    void updateDraggedCard(card, () => api.moveCard(project.slug, card, status));
  };
  return (
    <section ref={layout} className={selectedCard ? "board-layout details-open" : "board-layout"}>
      {!boardRead.received ? <div className="loading-state">
        <h1>{project.name}</h1>
        {boardRead.error ? <>
          <p role="alert">Could not load this board. {boardRead.error}</p>
          <button type="button" aria-disabled={boardRead.retrying} onClick={() => {
            if (!boardRead.retrying) void onImportCommitted();
          }}>Retry loading board</button>
        </> : <p role="status">Loading board…</p>}
      </div> : (
      <div className="board-main">
        <BoardToolbar projectName={project.name} cardCount={cardCount} laneCount={lanes.length}
          search={{ panelId: searchId, expanded: search.open, count: filterCount, trigger: searchTrigger,
            onToggle: () => {
              focusSearchTitle.current = !search.open;
              updateSearch({ ...search, open: !search.open });
            } }}
          matchingCount={matchingCount}
          groupByLane={groupByLane} onToggleGrouping={() => setGroupByLane((grouped) => !grouped)}
          laneViewControl={(element) => { laneViewControl.current = element; }}
          focusedLane={focusLane === undefined ? undefined : {
            name: focusLane, allLanesHref: boardHref(project.slug),
            onShowAll: () => { pendingLaneFocus.current = true; onShowAllLanes(); },
          }}
          linesEnabled={lines.enabled} onToggleLines={lines.toggle} legend={<RelationshipLegend />}
          onOpenTools={onOpenTools} createTrigger={createTrigger}
          onCreate={() => { setShowImport(null); setShowCreate(true); }} transferTrigger={transferTrigger}
          onImport={(kind) => { setShowCreate(false); setShowImport(kind); }}
          onExport={() => void downloadExport()} exportBusy={exportBusy}
          archiveHref={archiveHref(project.slug)} onOpenArchive={onOpenArchive} />
        <div className="board-inline-tools">
          {boardRead.error && <div className="error-banner">
            <span role="alert">Could not refresh this board. {boardRead.error}</span>
            <button type="button" aria-disabled={boardRead.retrying} onClick={() => {
              if (!boardRead.retrying) void onImportCommitted();
            }}>Retry refresh</button>
          </div>}
          <div id={searchId} hidden={!search.open} onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.preventDefault();
            event.stopPropagation();
            updateSearch({ ...search, open: false });
            searchTrigger.current?.focus();
          }}>
            {search.open && <BoardSearchPanel id={`${searchId}-fields`} titleInput={searchTitle} criteria={search.filters} statuses={STATUSES} lanes={lanes} tags={tagChoices}
              onChange={(filters) => updateSearch({ ...search, filters })}
              onClear={() => updateSearch({ ...search, filters: EMPTY_BOARD_FILTERS })} />}
          </div>
          {showCreate && <CardCreator api={api} project={project.slug} lanes={lanes} initialLane={focusLane} onCreated={(card) => { onCardAdded(card); setShowCreate(false); onSelect(card); }} onCancel={() => { setShowCreate(false); createTrigger.current?.focus(); }} onError={onError} />}
          {showImport === "markdown" && <MarkdownImporter key={`import:${project.slug}`} api={api} project={project.slug} onImported={(shouldRestoreFocus) => { onImportCommitted(); if (shouldRestoreFocus) transferTrigger.current?.focus(); }} onCancel={() => { restoreImportFocus.current = true; setShowImport(null); }} />}
          {showImport === "json" && <StructuredImporter key={`json-import:${project.slug}`} api={api} project={project.slug} onImported={onImportCommitted} onCancel={() => { restoreImportFocus.current = true; setShowImport(null); }} />}
        </div>
        <BoardGrid key={project.slug} projectSlug={project.slug} projectName={project.name} cards={board.cards} matchingCards={matchingCards} lanes={lanes}
          groupByLane={groupByLane} focusLane={focusLane} onOpenLane={(lane) => { pendingLaneFocus.current = true; onOpenLane(lane); }}
          showLines={lines.enabled} selectedId={selectedCard?.id}
          onMoveCard={moveDraggedCard}
          onReorderCard={(card, beforeCardId) => void updateDraggedCard(card, () => api.reorderCard(project.slug, card, beforeCardId), true)}
          renderCard={(card) => <BoardCard project={project.slug} card={card} lane={focusLane} selected={card.id === selectedCard?.id} onSelect={onSelect} linkRef={(element) => {
            if (element) cardTriggers.current.set(card.id, element);
            else cardTriggers.current.delete(card.id);
          }} />} />
      </div>
      )}
      {selectedCard && <CardDetails key={`${project.slug}:${selectedCard.id}`} api={api} project={project.slug} card={selectedCard} board={board} suspendModal={suspendCardModal}
        feedbackMoveRequested={feedbackMove?.project === project.slug && feedbackMove.cardId === selectedCard.id} onFeedbackMovePrepared={clearFeedbackMove}
        onOpenCard={onSelect} onUpdated={onCardUpdated} onBoardChanged={onImportCommitted} onArchived={(card) => {
        if (selectedCardId.current === card.id) {
          pendingCardFocus.current = card.id;
          pendingMembershipRemoval.current = card.id;
        }
        onCardArchived(card);
      }} onClose={closeDetails} />}
    </section>
  );
}

function ArchiveView({ api, project, archive, activeBoard, loading, selectedCard, onSelect, onCloseDetails, onBack, onOpenActive, onCardRestored }: {
  api: NagareApi; project: Project; archive: Board; activeBoard: Board; loading: boolean; selectedCard: Card | null;
  onSelect: (card: Card) => void; onCloseDetails: () => void; onBack: () => void; onOpenActive: (card: Card) => void;
  onCardRestored: (card: Card) => void;
}) {
  const layout = useRef<HTMLElement>(null);
  const cardTriggers = useRef(new Map<string, HTMLAnchorElement>());
  const pendingCardFocus = useRef<string | null>(null);
  const lastSelectedCard = useRef<string | null>(null);
  const pendingMembershipRemoval = useRef<string | null>(null);
  const selectedCardId = useRef<string | null>(selectedCard?.id ?? null);
  selectedCardId.current = selectedCard?.id ?? null;
  useEffect(() => {
    if (selectedCard) {
      lastSelectedCard.current = selectedCard.id;
      return;
    }
    const previous = pendingCardFocus.current ?? lastSelectedCard.current;
    if (!previous) return;
    const trigger = cardTriggers.current.get(previous);
    trigger?.focus();
    if (document.activeElement === trigger && pendingMembershipRemoval.current === previous) return;
    if (document.activeElement !== trigger) (layout.current?.querySelector<HTMLElement>(".archive-list") ?? layout.current?.querySelector<HTMLElement>(".archive-main"))?.focus();
    pendingCardFocus.current = null;
    lastSelectedCard.current = null;
    pendingMembershipRemoval.current = null;
  }, [archive.cards, selectedCard]);
  const closeDetails = () => {
    pendingCardFocus.current = selectedCard?.id ?? null;
    onCloseDetails();
  };
  return (
    <section ref={layout} className={selectedCard ? "board-layout details-open" : "board-layout"}>
      <div className="archive-main" tabIndex={-1}>
        <header className="page-heading">
          <div><h1>Archived cards</h1><p>{project.name} · {archive.cards.length} archived</p></div>
          <a className="button-link" href={boardHref(project.slug)} onClick={(event) => followWorkspaceLink(event, onBack)}>Back to board</a>
        </header>
        {loading && archive.cards.length === 0 ? <div className="loading-state" role="status">Loading archived cards…</div> : archive.cards.length === 0 ? (
          <div className="empty-state"><HistoryIcon /><h2>No archived cards</h2><p>Cards can be archived from their details.</p></div>
        ) : (
          <div className="archive-list" role="list" aria-label={`${project.name} archived cards`} tabIndex={0}>
            {archive.cards.map((card) => (
              <article key={card.id} role="listitem" className={card.id === selectedCard?.id ? "archive-item selected" : "archive-item"}>
                <a ref={(element) => { if (element) cardTriggers.current.set(card.id, element); else cardTriggers.current.delete(card.id); }} href={cardHref(project.slug, card.id)} onClick={(event) => followWorkspaceLink(event, () => onSelect(card))} aria-label={`Open archived ${card.title}`}>{card.title}</a>
                <p>{card.lane} · {STATUS_LABEL[card.status]}</p>
                {card.archivedAt && <time dateTime={card.archivedAt}>Archived {commentTime(card.archivedAt)}</time>}
              </article>
            ))}
          </div>
        )}
      </div>
      {selectedCard && <CardDetails key={`${project.slug}:${selectedCard.id}:archived`} api={api} project={project.slug} card={selectedCard} board={activeBoard} archived onOpenCard={onOpenActive} onUpdated={() => undefined} onRestored={(card) => {
        if (selectedCardId.current === card.id) {
          pendingCardFocus.current = card.id;
          pendingMembershipRemoval.current = card.id;
        }
        onCardRestored(card);
      }} onClose={closeDetails} />}
    </section>
  );
}

function MarkdownImporter({ api, project, onImported, onCancel }: { api: NagareApi; project: string; onImported: (shouldRestoreFocus: boolean) => void; onCancel: () => void }) {
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<(ImportPreview & { source: string }) | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const mounted = useRef(true);
  const sourceRef = useRef(source);
  const previewSequence = useRef(0);
  const pendingImport = useRef(false);
  const retryImport = useRef<{ source: string; expectedCandidates: ImportCandidate[]; requestId: string } | null>(null);
  const fileSequence = useRef(0);
  const cancelButton = useRef<HTMLButtonElement>(null);
  sourceRef.current = source;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; previewSequence.current += 1; };
  }, []);
  const byteCount = new TextEncoder().encode(source).length;
  const lineCount = source ? source.split(/\r\n?|\n/).length : 0;
  const updateSource = (value: string) => {
    fileSequence.current += 1;
    sourceRef.current = value;
    previewSequence.current += 1;
    retryImport.current = null;
    setSource(value);
    setPreview(null);
    setPreviewBusy(false);
    setError(null);
    setResult(null);
  };
  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    const sequence = ++fileSequence.current;
    setError(null);
    if (!/\.(md|txt)$/i.test(file.name)) { setError("Choose a .md or .txt file."); return; }
    if (file.size > 16_384) { setError("Choose a file up to 16,384 bytes."); return; }
    try {
      const contents = await file.text();
      if (!mounted.current || fileSequence.current !== sequence) return;
      updateSource(contents);
    } catch (reason) {
      if (mounted.current && fileSequence.current === sequence) setError(errorMessage(reason));
    }
  };
  const requestPreview = async () => {
    if (previewBusy || !source.trim()) return;
    const requestedSource = source;
    const sequence = ++previewSequence.current;
    retryImport.current = null;
    setPreviewBusy(true);
    setPreview(null);
    setError(null);
    setResult(null);
    try {
      const response = await api.previewMarkdownImport(project, requestedSource);
      if (!mounted.current || previewSequence.current !== sequence || sourceRef.current !== requestedSource) return;
      setPreview({ ...response, source: requestedSource });
    } catch (reason) {
      if (mounted.current && previewSequence.current === sequence) setError(errorMessage(reason));
    } finally {
      if (mounted.current && previewSequence.current === sequence) setPreviewBusy(false);
    }
  };
  const importCards = async () => {
    if (pendingImport.current || !preview || preview.source !== source || preview.candidates.length === 0) return;
    const expectedCandidates = preview.candidates;
    const request = retryImport.current?.source === preview.source && retryImport.current.expectedCandidates === expectedCandidates
      ? retryImport.current
      : { source: preview.source, expectedCandidates, requestId: crypto.randomUUID() };
    retryImport.current = request;
    pendingImport.current = true;
    setImportBusy(true);
    setError(null);
    setResult(null);
    try {
      const receipt = await api.importMarkdown(project, request);
      const activeElement = document.activeElement;
      const shouldRestoreFocus = activeElement === document.body || activeElement instanceof HTMLButtonElement && activeElement.textContent?.startsWith("Import") === true;
      if (retryImport.current === request) retryImport.current = null;
      onImported(shouldRestoreFocus);
      if (mounted.current) {
        setSource((current) => current === request.source ? "" : current);
        setPreview((current) => current?.source === request.source ? null : current);
        setResult(`Imported ${receipt.cardIds.length} ${receipt.cardIds.length === 1 ? "card" : "cards"}.`);
      }
    } catch (reason) {
      const ambiguous = !(reason instanceof ApiError) || reason.status === 408 || reason.status >= 500;
      if (!ambiguous && retryImport.current === request) retryImport.current = null;
      if (mounted.current) {
        if (reason instanceof ApiError && reason.status === 409) {
          setPreview(null);
          setError("The board changed since this preview. Preview the Markdown again.");
        } else {
          setError(errorMessage(reason));
        }
      }
    } finally {
      pendingImport.current = false;
      if (mounted.current) setImportBusy(false);
    }
  };
  return (
    <section className="markdown-import" aria-labelledby="markdown-import-heading" onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (source || preview || previewBusy || importBusy) cancelButton.current?.focus();
      else onCancel();
    }}>
      <header><div><h2 id="markdown-import-heading">Import Markdown</h2><p>Preview unchecked tasks before adding them to this board.</p></div><button ref={cancelButton} type="button" onClick={onCancel}>Cancel</button></header>
      <form onSubmit={(event) => { event.preventDefault(); void requestPreview(); }}>
        <label htmlFor="markdown-backlog">Markdown backlog</label>
        <label className="import-file-label">Or choose a Markdown file (.md or .txt)<input type="file" accept=".md,.txt,text/markdown,text/plain" onChange={(event) => { void loadFile(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
        <textarea id="markdown-backlog" value={source} onChange={(event) => updateSource(event.currentTarget.value)} rows={8} autoFocus />
        <div className="import-source-meta"><span>{byteCount.toLocaleString()} bytes · {lineCount} lines</span><span>Limits: 16,384 UTF-8 bytes, 500 lines, 50 candidates</span></div>
        <button className="primary-button" disabled={previewBusy || !source.trim()}>{previewBusy ? "Previewing…" : "Preview"}</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && <p className="import-result" role="status">{result}</p>}
      {preview && (
        <div className="import-preview">
          <section aria-labelledby="import-candidates-heading">
            <h3 id="import-candidates-heading">Candidates ({preview.candidates.length})</h3>
            {preview.candidates.length === 0 ? <p className="empty-copy">No cards are ready to import.</p> : (
              <ol aria-label="Import candidates">{preview.candidates.map((candidate) => <li key={`${candidate.line}:${candidate.title}`}><strong>{candidate.title}</strong><span>Lane {candidate.lane} · line {candidate.line}</span></li>)}</ol>
            )}
          </section>
          {preview.skipped.length > 0 && <section aria-labelledby="import-skipped-heading"><h3 id="import-skipped-heading">Skipped ({preview.skipped.length})</h3><ul aria-label="Skipped Markdown lines">{preview.skipped.map((item, index) => <li key={`${item.line}:${item.reason}:${index}`}><span>Line {item.line}</span><strong>{IMPORT_SKIP_LABEL[item.reason]}</strong></li>)}</ul></section>}
          <button className="primary-button" type="button" disabled={importBusy || preview.candidates.length === 0} onClick={() => void importCards()}>{importBusy ? "Importing…" : `Import ${preview.candidates.length} ${preview.candidates.length === 1 ? "card" : "cards"}`}</button>
        </div>
      )}
    </section>
  );
}

function BoardCard({ project, card, lane, selected, onSelect, linkRef }: { project: string; card: Card; lane?: string; selected: boolean; onSelect: (card: Card) => void; linkRef: (element: HTMLAnchorElement | null) => void }) {
  const statusAge = compactAge(card.statusSince);
  const updatedAt = card.updatedAt ? Date.parse(card.updatedAt) : Number.NaN;
  const recentlyUpdated = Number.isFinite(updatedAt) && Date.now() - updatedAt < 60 * 60 * 1_000;
  const { parent, children = [], prerequisites = [], dependents = [], checklist = [] } = card;
  const blockingPrerequisites = prerequisites.filter((item) => item.blocking !== false);
  const blockedPrerequisites = blockingPrerequisites.filter((item) => item.status !== "done").length;
  const completed = checklist.filter((item) => item.checked).length;
  return (
    <article className={selected ? "board-card selected" : "board-card"}>
      <a ref={linkRef} className="card-link" href={cardHref(project, card.id, lane)} draggable={false} onClick={(event) => followWorkspaceLink(event, () => onSelect(card))} aria-label={`Open ${card.title}`}><span>{card.title}</span></a>
      {(parent || children.length || prerequisites.length || dependents.length || checklist.length) ? <div className="card-signals">
        {parent && <span title={`Subtask of ${parent.title}${parent.archived ? " (archived)" : ""}`}>↳ {parent.title}</span>}
        {children.length > 0 && <span>{children.length} subtask{children.length === 1 ? "" : "s"}</span>}
        {blockingPrerequisites.length > 0 && (
          <span className={blockedPrerequisites ? "signal-blocked" : ""}>
            {blockedPrerequisites
              ? `Waiting on ${blockedPrerequisites} prerequisite${blockedPrerequisites === 1 ? "" : "s"}`
              : `${blockingPrerequisites.length} prerequisite${blockingPrerequisites.length === 1 ? "" : "s"} done`}
          </span>
        )}
        {prerequisites.length > blockingPrerequisites.length && <span>{prerequisites.length - blockingPrerequisites.length} advisory</span>}
        {dependents.length > 0 && <span>Required by {dependents.length}</span>}
        {checklist.length > 0 && <span>Checklist {completed}/{checklist.length}</span>}
      </div> : null}
      <footer>
        <span className="card-id">#{card.id}</span>
        {card.focused && <span className="card-focus"><FocusIcon filled /> Focus</span>}
        {card.attention && <span className={card.attention.blocking ? "attention-pill blocking" : "attention-pill"}>
          {card.attention.blocking ? <AttentionIcon /> : <QuestionIcon />}
          {card.attention.blocking ? "Blocked" : card.attention.requestedBy === "agent" ? "Question" : "Attention"}
        </span>}
        {card.agentRun && (card.status === "in_progress" || card.status === "releasing") && <CardAgentActivity run={card.agentRun} statusSince={card.statusSince} />}
        <span className="card-recency">
          {recentlyUpdated && <span className="recent-dot" title="Updated within the last hour"><span className="sr-only">Recently updated. </span></span>}
          {statusAge && <span title={`In ${STATUS_LABEL[card.status].toLowerCase()} since ${card.statusSince}`}>In status {statusAge}</span>}
        </span>
      </footer>
    </article>
  );
}

function CardCreator({ api, project, lanes, initialLane, onCreated, onCancel, onError }: { api: NagareApi; project: string; lanes: string[]; initialLane?: string; onCreated: (card: Card) => void; onCancel: () => void; onError: (error: unknown) => void }) {
  const [title, setTitle] = useState("");
  const [lane, setLane] = useState(initialLane ?? lanes[0] ?? "General");
  const [externalId, setExternalId] = useState("");
  const [creating, setCreating] = useState(false);
  const field = useId();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    try { onCreated(await api.createCard(project, { title: title.trim(), lane: lane.trim(), ...(externalId ? { externalId } : {}) })); }
    catch (error) { setCreating(false); onError(error); }
  };
  return (
    <form className="quick-create" aria-labelledby={field} onSubmit={(event) => void submit(event)}>
      <h2 id={field}><PlusIcon />New card</h2>
      <div className="create-fields">
        <div className="form-field">
          <label htmlFor={field + "-title"}>Card title</label>
          <input id={field + "-title"} name="title" value={title} onChange={(event) => setTitle(event.currentTarget.value)}
            required pattern=".*\S.*" autoFocus placeholder="What needs doing?" />
        </div>
        <div className="form-field">
          <label htmlFor={field + "-lane"}>Lane</label>
          <input id={field + "-lane"} name="lane" list="known-lanes" value={lane} onChange={(event) => setLane(event.currentTarget.value)} required pattern=".*\S.*" />
          <datalist id="known-lanes">{lanes.map((item) => <option value={item} key={item} />)}</datalist>
        </div>
        <div className="form-field">
          <label htmlFor={field + "-external"}>External ID (optional)</label>
          <input id={field + "-external"} name="externalId" autoCorrect="off" autoCapitalize="none" spellCheck={false}
            aria-describedby={field + "-hint"} value={externalId} onChange={(event) => setExternalId(event.currentTarget.value)} maxLength={200} />
        </div>
      </div>
      <div className="create-actions">
        <p id={field + "-hint"} className="field-note">An external ID must be unique in this project and cannot be changed later.</p>
        <div className="form-actions">
          <button type="button" disabled={creating} onClick={onCancel}>Cancel</button>
          <button className="primary-button" type="submit" aria-disabled={creating}>{creating ? "Creating…" : "Create card"}</button>
        </div>
      </div>
    </form>
  );
}

function CardDetails({ api, project, card, board, archived = false, suspendModal, feedbackMoveRequested = false, onFeedbackMovePrepared, onOpenCard, onUpdated, onArchived, onRestored, onBoardChanged, onClose }: {
  api: NagareApi; project: string; card: Card; board: Board; archived?: boolean; suspendModal?: boolean;
  feedbackMoveRequested?: boolean; onFeedbackMovePrepared?: () => void;
  onOpenCard?: (card: Card) => void;
  onUpdated: (card: Card) => void; onArchived?: (card: Card) => void; onRestored?: (card: Card) => void;
  onBoardChanged?: () => void; onClose: () => void;
}) {
  const titleId = useId();
  const laneId = useId();
  const descriptionId = useId();
  const tagsId = useId();
  const commentId = useId();
  const moveId = useId();
  const [linkNotice, setLinkNotice] = useState("");
  const [showMove, setShowMove] = useState(false);
  const [status, setStatus] = useState<Status>(card.status);
  const [beforeCardId, setBeforeCardId] = useState("");
  const [moveFeedback, setMoveFeedback] = useState("");
  const [answer, setAnswer] = useState("");
  const [editingDetails, setEditingDetails] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftLane, setDraftLane] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [detailsVersion, setDetailsVersion] = useState(card.version);
  const [detailsConflict, setDetailsConflict] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [comments, setComments] = useState<CardComment[]>([]);
  const [commentsBefore, setCommentsBefore] = useState<string | null>(null);
  const [nextCommentsBefore, setNextCommentsBefore] = useState<string | null>(null);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moveTrigger = useRef<HTMLButtonElement>(null);
  const moveStatusField = useRef<HTMLSelectElement>(null);
  const focusMoveStatus = useRef(false);
  const moveFeedbackField = useRef<HTMLTextAreaElement>(null);
  const detailsCancel = useRef<HTMLButtonElement>(null);
  const commentsMounted = useRef(true);
  const commentsReadSequence = useRef(0);
  const pendingOlderComments = useRef(false);
  const latestCommentCount = useRef(cardCommentCount(card));
  const previousCommentCount = useRef(cardCommentCount(card));
  const pendingCommentWrite = useRef(false);
  const retryComment = useRef<{ draft: string; body: string; requestId: string } | null>(null);
  // Keep the submit buttons focusable while rejecting repeated submissions.
  const pendingWrite = useRef(false);
  useEffect(() => { setStatus(card.status); setBeforeCardId(""); }, [card.id, card.status]);
  useEffect(() => {
    setEditingDetails(false);
    setDraftTitle(card.title);
    setDraftLane(card.lane);
    setDraftDescription(cardDescription(card));
    setDraftTags(cardTags(card).join("\n"));
    setDetailsVersion(card.version);
    setDetailsConflict(false);
    setDetailsError(null);
  }, [project, card.id]);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [card.id]);
  useEffect(() => {
    if (!busy && document.activeElement === document.body) heading.current?.focus({ preventScroll: true });
  }, [busy]);
  useLayoutEffect(() => {
    if (feedbackMoveRequested && card.status === "feedback") {
      focusMoveStatus.current = false;
      setBeforeCardId("");
      if (!showMove || status !== "ready") {
        setShowMove(true);
        setStatus("ready");
        return;
      }
      moveFeedbackField.current?.focus();
    } else if (showMove && focusMoveStatus.current) {
      focusMoveStatus.current = false;
      moveStatusField.current?.focus();
    }
    if (feedbackMoveRequested) onFeedbackMovePrepared?.();
  }, [feedbackMoveRequested, card.status, showMove, status, onFeedbackMovePrepared]);
  latestCommentCount.current = cardCommentCount(card);
  const loadComments = useCallback(async (before: string | null) => {
    if (!commentsMounted.current) return;
    const sequence = ++commentsReadSequence.current;
    pendingOlderComments.current = before !== null;
    setCommentsLoading(true);
    setCommentsError(null);
    try {
      const page = await api.comments(project, card.id, before ?? undefined);
      if (!commentsMounted.current || commentsReadSequence.current !== sequence) return;
      setComments(page.comments);
      setCommentsBefore(before);
      setNextCommentsBefore(page.nextBefore);
    } catch (error) {
      if (commentsMounted.current && commentsReadSequence.current === sequence) setCommentsError(errorMessage(error));
    } finally {
      if (commentsMounted.current && commentsReadSequence.current === sequence) {
        pendingOlderComments.current = false;
        setCommentsLoading(false);
      }
    }
  }, [api, project, card.id]);
  useEffect(() => {
    commentsMounted.current = true;
    void loadComments(null);
    return () => { commentsMounted.current = false; commentsReadSequence.current += 1; };
  }, [loadComments]);
  useEffect(() => {
    const count = cardCommentCount(card);
    if (previousCommentCount.current === count) return;
    if (commentsBefore === null && pendingOlderComments.current) return;
    previousCommentCount.current = count;
    if (commentsBefore === null) void loadComments(null);
  }, [card, commentsBefore, commentsLoading, loadComments]);
  const reportActionError = (error: unknown) => setActionError(errorMessage(error));
  const run = async (action: () => Promise<Card>, handleError: (error: unknown) => void = reportActionError, apply: (card: Card) => void = onUpdated): Promise<Card | null> => {
    if (pendingWrite.current) return null;
    pendingWrite.current = true;
    setActionError(null);
    setBusy(true);
    try {
      const updated = await action();
      apply(updated);
      return updated;
    } catch (error) {
      handleError(error);
      return null;
    } finally {
      pendingWrite.current = false;
      setBusy(false);
    }
  };
  const beginDetailsEdit = () => {
    setDraftTitle(card.title);
    setDraftLane(card.lane);
    setDraftDescription(cardDescription(card));
    setDraftTags(cardTags(card).join("\n"));
    setDetailsVersion(card.version);
    setDetailsConflict(false);
    setDetailsError(null);
    setEditingDetails(true);
  };
  const reloadDetails = () => {
    void run(async () => {
      const refreshed = await api.board(project);
      const latest = refreshed.cards.find((candidate) => candidate.id === card.id);
      if (!latest) throw new Error("This card is no longer available.");
      return latest;
    }).then((latest) => {
      if (!latest) return;
      setDraftTitle(latest.title);
      setDraftLane(latest.lane);
      setDraftDescription(cardDescription(latest));
      setDraftTags(cardTags(latest).join("\n"));
      setDetailsVersion(latest.version);
      setDetailsConflict(false);
      setDetailsError(null);
    });
  };
  const saveDetails = () => {
    const title = draftTitle.trim();
    const lane = draftLane.trim();
    if (!title || !lane) {
      setDetailsError("Title and lane are required.");
      return;
    }
    const description = draftDescription.trim();
    if (Array.from(description).length > 4_000) {
      setDetailsError("The description can contain up to 4000 characters.");
      return;
    }
    const parsed = parseTags(draftTags);
    if (!parsed.tags) {
      setDetailsError(parsed.error ?? "The tags are invalid.");
      return;
    }
    setDetailsError(null);
    setDetailsConflict(false);
    void run(
      () => api.updateCardDetails(project, card.id, { title, lane, description, tags: parsed.tags!, expectedVersion: detailsVersion }),
      (error) => {
        if (error instanceof ApiError && error.status === 409) setDetailsConflict(true);
        else reportActionError(error);
      },
    ).then((updated) => {
      if (!updated) return;
      setEditingDetails(false);
      setDetailsVersion(updated.version);
    });
  };
  const submitComment = async () => {
    if (pendingCommentWrite.current) return;
    const body = commentDraft.trim();
    if (!body) {
      setCommentsError("Write a comment before adding it.");
      return;
    }
    if (Array.from(body).length > 4_000) {
      setCommentsError("A comment can contain up to 4000 characters.");
      return;
    }
    const request = retryComment.current?.draft === commentDraft
      ? retryComment.current
      : { draft: commentDraft, body, requestId: crypto.randomUUID() };
    retryComment.current = request;
    pendingCommentWrite.current = true;
    setCommentBusy(true);
    setCommentsError(null);
    try {
      const result = await api.addComment(project, card.id, request.body, request.requestId);
      if (retryComment.current === request) retryComment.current = null;
      onUpdated(result.card);
      if (commentsMounted.current) {
        setCommentDraft((current) => current === request.draft ? "" : current);
        void loadComments(null);
      }
    } catch (error) {
      const requestMayHaveCommitted = !(error instanceof ApiError) || error.status === 408 || error.status >= 500;
      if (!requestMayHaveCommitted && retryComment.current === request) retryComment.current = null;
      if (commentsMounted.current) setCommentsError(errorMessage(error));
    } finally {
      pendingCommentWrite.current = false;
      if (commentsMounted.current) setCommentBusy(false);
    }
  };
  const targetCards = board.cards.filter((candidate) => candidate.status === status && candidate.id !== card.id).sort((a, b) => a.rank - b.rank);
  const returningForChanges = card.status === "feedback" && status === "ready";
  const hasFeedbackDraft = card.status === "feedback" && moveFeedback.trim() !== "";
  const archiveBlockedByDraft = editingDetails || commentBusy || commentDraft.trim() !== ""
    || hasFeedbackDraft || status !== card.status || beforeCardId !== "";
  const closeMove = () => {
    setShowMove(false);
    moveTrigger.current?.focus({ preventScroll: true });
  };
  const handleMoveEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !showMove) return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy) closeMove();
  };
  const cancelMove = () => {
    if (busy) return;
    setStatus(card.status);
    setBeforeCardId("");
    setMoveFeedback("");
    closeMove();
  };
  const applyMove = (event: FormEvent) => {
    event.preventDefault();
    const feedback = returningForChanges ? moveFeedback.trim() : "";
    if (Array.from(feedback).length > 4_000) {
      setActionError("Feedback can contain up to 4000 characters.");
      return;
    }
    void run(() => api.moveCard(project, card, status, beforeCardId || undefined, feedback)).then((moved) => {
      if (!moved) return;
      setBeforeCardId("");
      if (returningForChanges) setMoveFeedback("");
      closeMove();
    });
  };
  const copyCardLink = async () => {
    try {
      await navigator.clipboard.writeText(new URL(cardHref(project, card.id), window.location.origin).href);
      setLinkNotice("Link copied.");
    } catch {
      setLinkNotice("Could not copy the link. Copy the address from your browser.");
    }
  };
  const toggleFocus = () => {
    const expectedVersion = card.version;
    void run(() => api.updateCardDetails(project, card.id, { focused: !card.focused, expectedVersion })).then((updated) => {
      if (updated) setDetailsVersion((version) => version === expectedVersion ? updated.version : version);
    });
  };
  return (
    <TaskDetailsFrame titleId={`${titleId}-card-title`} label={`Card details: ${card.title}`} onClose={onClose} suspendModal={suspendModal}
      notice={actionError && <div className="error-banner"><span role="alert">{actionError}</span><button type="button" onClick={() => {
        heading.current?.focus({ preventScroll: true });
        setActionError(null);
      }}>Dismiss</button></div>}
      header={
        <div>
          <div className="detail-context">
            <span className="detail-status" data-status={card.status}>{STATUS_LABEL[card.status]}</span>
            <span>{card.lane}</span><span>#{card.id}</span>{archived && <span>Archived</span>}
          </div>
          <h2 ref={heading} id={`${titleId}-card-title`} tabIndex={-1}>{card.title}</h2>
          <div className="card-link-actions">
            <button type="button" className="action-with-icon" onClick={() => void copyCardLink()}><CopyLinkIcon /> Copy link</button>
            {archived
              ? card.focused && <span className="card-focus"><FocusIcon filled /> Focus</span>
              : <button type="button" className="action-with-icon" aria-pressed={card.focused === true} aria-disabled={busy} onClick={toggleFocus}>
                <FocusIcon filled={card.focused} /> Focus
              </button>}
            {!archived && <button ref={moveTrigger} type="button" className="action-with-icon card-move-trigger" aria-label="Move card"
              title="Move card" aria-expanded={showMove} aria-controls={showMove ? moveId : undefined} aria-disabled={busy}
              onKeyDown={handleMoveEscape} onClick={() => {
                if (busy) return;
                if (showMove) closeMove();
                else {
                  focusMoveStatus.current = true;
                  setShowMove(true);
                }
              }}><MoveIcon /></button>}
            {!archived && <CardWorkflows api={api} project={project} card={card} board={board} onUpdated={onUpdated}
              onBoardChanged={onBoardChanged ?? (() => undefined)} onError={reportActionError} ownerBusy={busy}
              archiveDisabledReason={archiveBlockedByDraft ? "Finish editing or clear your draft before archiving." : undefined}
              onArchive={onArchived ? async (expectedVersion) => Boolean(await run(
                () => api.archiveCard(project, { ...card, version: expectedVersion }),
                (error) => { throw error; },
                onArchived,
              )) : undefined} />}
            <span role="status">{linkNotice}</span>
          </div>
        </div>
      }>
      {!archived && showMove && <section id={moveId} className="details-section card-move-panel" onKeyDown={handleMoveEscape}>
        {card.status === "feedback" && <p className="field-note">Move to Ready for changes, Release to approve shipping, or Done if the work needs no release.</p>}
        {card.status === "releasing" && <p className="field-note">Move to Done after all required release steps succeed.</p>}
        <form aria-label="Move card" onSubmit={applyMove}>
          <label>Status<select ref={moveStatusField} value={status} disabled={busy}
            onChange={(event) => { setStatus(event.currentTarget.value as Status); setBeforeCardId(""); }}>
            {STATUSES.map((item) => <option value={item} key={item}>{STATUS_LABEL[item]}</option>)}
          </select></label>
          <label>Place before<select value={beforeCardId} disabled={busy} onChange={(event) => setBeforeCardId(event.currentTarget.value)}>
            <option value="">End of column</option>
            {targetCards.map((candidate) => <option value={candidate.id} key={candidate.id}>{candidate.title}</option>)}
          </select></label>
          {returningForChanges && <label className="move-feedback">Feedback (optional)<textarea ref={moveFeedbackField} value={moveFeedback} rows={3}
            maxLength={8_000} readOnly={busy} onChange={(event) => setMoveFeedback(event.currentTarget.value)} /></label>}
          <div className="form-actions card-move-actions">
            <button type="submit" className="primary-button action-with-icon" aria-disabled={busy}><MoveIcon /> Apply move</button>
            <button type="button" aria-disabled={busy} onClick={cancelMove}>Cancel move</button>
          </div>
        </form>
      </section>}
      {card.attention && (
        <section className={card.attention.blocking ? "attention-panel blocking" : "attention-panel"}>
          <strong><AttentionIcon />{card.attention.blocking ? "Blocking question" : "Attention requested"}</strong>
          <p>{card.attention.question}</p>
          {!archived && <form onSubmit={(event) => { event.preventDefault(); void run(() => api.resolveAttention(project, card, answer.trim())).then((succeeded) => { if (succeeded) setAnswer(""); }); }}>
            <label>Your answer<textarea value={answer} onChange={(event) => setAnswer(event.currentTarget.value)} rows={3} required /></label>
            <button className="primary-button" aria-disabled={busy}>Answer and resolve</button>
          </form>}
        </section>
      )}
      {card.lastAnswer && <section className="last-answer"><span>Latest answer</span><p>{card.lastAnswer}</p></section>}
      <section className="details-section card-content">
        <div className="details-heading"><h3 id={titleId + "-heading"}><NotesIcon />Details</h3>{!archived && !editingDetails && <button type="button" className="action-with-icon" onClick={beginDetailsEdit}><EditIcon /> Edit details</button>}</div>
        {editingDetails ? (
          <form aria-labelledby={titleId + "-heading"} onSubmit={(event) => { event.preventDefault(); saveDetails(); }} onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            detailsCancel.current?.focus();
          }}>
            {(detailsConflict || card.version !== detailsVersion) && (
              <div className="inline-conflict" role="alert">
                <span>This card changed while you were editing.</span>
                <button type="button" aria-disabled={busy} onClick={reloadDetails}>Reload latest</button>
              </div>
            )}
            {detailsError && <p className="form-error" role="alert">{detailsError}</p>}
            <div className="form-field"><label htmlFor={titleId}>Title</label><input id={titleId} name="title" autoFocus pattern=".*\S.*" value={draftTitle} onChange={(event) => setDraftTitle(event.currentTarget.value)} required /></div>
            <div className="form-field"><label htmlFor={laneId}>Lane</label><input id={laneId} name="lane" pattern=".*\S.*" list={`${laneId}-options`} value={draftLane} onChange={(event) => setDraftLane(event.currentTarget.value)} required /><datalist id={`${laneId}-options`}>{(board.lanes ?? Array.from(new Set(board.cards.map((candidate) => candidate.lane)))).map((lane) => <option key={lane} value={lane} />)}</datalist></div>
            <div className="form-field"><label htmlFor={descriptionId}>Description</label><textarea id={descriptionId} name="description" placeholder="Add context or acceptance criteria" value={draftDescription} onChange={(event) => setDraftDescription(event.currentTarget.value)} rows={6} /></div>
            <div className="form-field"><label htmlFor={tagsId}>Tags, one per line</label><textarea id={tagsId} name="tags" aria-describedby={tagsId + "-hint"} value={draftTags} onChange={(event) => setDraftTags(event.currentTarget.value)} rows={2} /><span className="field-note" id={tagsId + "-hint"}>Up to 10 unique tags, 40 characters each.</span></div>
            <div className="form-actions">
              <button className="primary-button action-with-icon" aria-disabled={busy}><SaveIcon /> Save details</button>
              <button ref={detailsCancel} type="button" aria-disabled={busy} onClick={() => { if (!busy) setEditingDetails(false); }}>Cancel</button>
            </div>
          </form>
        ) : (
          <>
            {cardDescription(card)
              ? <div className="details-copy"><Markdown remarkPlugins={[remarkGfm, remarkBreaks]}>{cardDescription(card)}</Markdown></div>
              : <p className="empty-copy">No description yet.</p>}
            {cardTags(card).length > 0 && <div className="tag-list" aria-label="Tags">{cardTags(card).map((tag) => <span key={tag}>{tag}</span>)}</div>}
          </>
        )}
      </section>
      <AgentActivityDetails card={card} />
      <CardDependencies api={api} project={project} card={card} board={board} archived={archived} onOpen={onOpenCard} onUpdated={onUpdated} onBoardChanged={onBoardChanged ?? (() => undefined)} />
      <CardStatusHistory api={api} project={project} card={card} />
      <section className="details-section comments-section" aria-labelledby={`${commentId}-heading`}>
        <div className="details-heading">
          <h3 id={`${commentId}-heading`}><CommentIcon />Comments <span className="comment-count">{cardCommentCount(card)}</span></h3>
          {commentsBefore !== null && <button type="button" onClick={() => void loadComments(null)}>Latest comments</button>}
        </div>
        {commentsLoading && comments.length === 0 ? <p className="empty-copy">Loading comments…</p> : comments.length === 0 ? <p className="empty-copy">No comments yet.</p> : (
          <ol className="comment-list">
            {comments.map((comment) => (
              <li key={comment.id}>
                <header><strong>{comment.author === "owner" ? "Owner" : "Agent"}</strong><time dateTime={comment.createdAt}>{commentTime(comment.createdAt)}</time></header>
                <p>{comment.body}</p>
              </li>
            ))}
          </ol>
        )}
        {commentsError && <p className="form-error" role="alert">{commentsError}</p>}
        <div className="comment-pagination">
          {nextCommentsBefore && <button type="button" aria-disabled={commentsLoading} onClick={() => { if (!commentsLoading) void loadComments(nextCommentsBefore); }}>Older comments</button>}
          {commentsBefore !== null && latestCommentCount.current > comments.length && <span>{latestCommentCount.current} total</span>}
        </div>
        {!archived && <form onSubmit={(event) => { event.preventDefault(); void submitComment(); }} onKeyDown={(event) => {
          if (event.key !== "Escape" || !commentDraft) return;
          event.preventDefault();
          event.stopPropagation();
        }}>
          <div className="form-field">
            <label htmlFor={commentId}>Comment</label>
            <textarea id={commentId} placeholder="Share an update or leave a note" value={commentDraft} onChange={(event) => {
              const value = event.currentTarget.value;
              setCommentDraft(value);
              if (retryComment.current?.draft !== value) retryComment.current = null;
            }} rows={2} maxLength={8_000} />
          </div>
          <button className="primary-button action-with-icon" aria-disabled={commentBusy}><CommentIcon /> Add comment</button>
        </form>}
      </section>
      {archived && (
        <section className="details-section archive-actions">
          <h3>Archived card</h3>
          <button className="primary-button" aria-disabled={busy} onClick={() => { if (onRestored) void run(() => api.restoreCard(project, card), reportActionError, onRestored); }}>Restore card</button>
        </section>
      )}
      <footer className="card-metadata"><span>Card {card.id}</span>{card.externalId && <span>External ID: {card.externalId} <button type="button" aria-label="Copy external ID" onClick={() => { if (card.externalId) void navigator.clipboard.writeText(card.externalId).catch(reportActionError); }}>Copy</button></span>}<span>Version {card.version}</span>{archived && <span>Archived</span>}</footer>
    </TaskDetailsFrame>
  );
}

function Changelog() {
  return (
    <section className="changelog-page">
      <header className="page-heading"><div><h1>Changelog</h1><p>What changed in Nagare.</p></div></header>
      <article><span>0.16.1</span><h2>Board reliability and keyboard navigation</h2><p>Boards show loading and retry states. Narrow boards open on a populated status, mobile navigation keeps keyboard focus, and the status light reflects database readiness.</p></article>
      <article><span>0.16.0</span><h2>Compact task actions and token breakdowns</h2><p>Use the header icons to move, merge, split, or archive cards. Recorded tokens shows separate input and output totals grouped by model or agent client.</p></article>
      <article><span>0.15.0</span><h2>Search by several tags</h2><p>Open Search and select tags on the board. A task matches when it has every selected tag.</p></article>
      <article><span>0.14.0</span><h2>Board search, Focus, and lane controls</h2><p>Search directly on the board, mark favourites with Focus, and manage lanes in a vertical list with drag handles and checkbox-based merge and split.</p></article>
      <article><span>0.13.0</span><h2>Full-screen task details</h2><p>Expand a task to fill the browser window. Restore the side pane to return to the board without losing your edits.</p></article>
      <article><span>0.12.0</span><h2>Status history and agent usage</h2><p>Card details show time spent in each status and recorded tokens from tracked agent runs. A subscribed coding session can receive Ready notifications.</p></article>
      <article><span>0.11.0</span><h2>Task IDs on board cards</h2><p>Each card shows its Nagare ID in a small tinted badge, so you can find it by number.</p></article>
      <article><span>0.10.0</span><h2>Board views and card order</h2><p>Switch lane grouping, open a bookmarkable single-lane view, collapse individual piles, and drag cards to change their rank.</p></article>
      <article><span>0.9.0</span><h2>Live card movement</h2><p>Visible cards slide into their new columns when their status changes. Nagare respects your reduced-motion setting.</p></article>
      <article><span>0.8.0</span><h2>Backend connection status</h2><p>The board header shows when the backend is reachable, being checked, or unreachable. Hover or focus the indicator for details.</p></article>
      <article><span>0.7.1</span><h2>Blood 0.0.28</h2><p>The board now runs on Blood 0.0.28. Your existing database and connection settings stay the same.</p></article>
      <article><span>0.7.0</span><h2>Feedback and release approval</h2><p>Agents hand finished work to the owner for review. Send cards back with a note, approve release, or archive them. Save board and card links and choose colors for each column.</p></article>
      <article><span>0.6.2</span><h2>Lift icon</h2><p>A card moving across a board is the new Nagare logo and browser tab icon.</p></article>
      <article><span>0.6.1</span><h2>More reliable local sign-in</h2><p>Use <code>make open</code> to reach the running board even when your shell has empty Compose credential variables.</p></article>
      <article><span>0.6.0</span><h2>Local browser sign-in</h2><p>Run <code>make open</code> to sign in on this machine and stay signed in through refreshes.</p></article>
      <article><span>0.5.1</span><h2>Markdown in task details</h2><p>Open a task to read its formatted description. Use Edit details to edit the Markdown source.</p></article>
      <article><span>0.5.0</span><h2>Live agent subscriptions and clearer cards</h2><p>Watch project changes with MCP Events. Trace dependencies with optional arrows and manage linked cards from the redesigned details panel.</p></article>
      <article><span>0.4.0</span><h2>Project export and import</h2><p>Export project history, import structured cards, find cards by external ID, and manage advisory links and archives from the board and MCP.</p></article>
      <article><span>0.3.0</span><h2>Card relationships and checklists</h2><p>Prerequisites, subtasks, checklist progress, and bulk Markdown import from the board and MCP.</p></article>
      <article><span>0.2.0</span><h2>Project workflows</h2><p>Project-scoped tokens, card and lane workflows, project search and activity, and a choice of appearance.</p></article>
      <article><span>0.1.0</span><h2>The first current</h2><p>A compact project board, attention handoffs, owner inbox, and agent-ready API.</p></article>
    </section>
  );
}
