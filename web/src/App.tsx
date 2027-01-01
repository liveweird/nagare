import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CardAgentActivity } from "./AgentActivity";
import { ApiError, NagareApi, type BoardAccess } from "./api";
import { readAppearance, saveAppearance, type Appearance } from "./appearance";
import { BoardGrid } from "./BoardGrid";
import { BoardSearchPanel } from "./BoardSearchPanel";
import { BoardToolbar } from "./BoardToolbar";
import { boardCutoff, boardFilterCount, boardTagChoices, EMPTY_BOARD_FILTERS, filterBoardCards, type BoardFilters } from "./boardFilters";
import { orderedBoardLanes } from "./boardSnapshot";
import { CardCreator } from "./CardCreator";
import { CardDetails } from "./CardDetails";
import { RelationshipLegend, useRelationshipLines } from "./RelationshipLines";
import { ConnectionStatus } from "./ConnectionStatus";
import { errorMessage } from "./errors";
import { AttentionIcon, ChevronIcon, FocusIcon, HistoryIcon, MenuIcon, PlusIcon, QuestionIcon, UserIcon } from "./icons";
import { Logo } from "./logo";
import { MarkdownImporter } from "./MarkdownImporter";
import { useOwnerConnection, useOwnerDisconnect } from "./ownerConnection";
import { ProjectAgentTokens } from "./ProjectAgentTokens";
import { ProjectTools } from "./ProjectTools";
import { archiveHref, boardHref, cardHref, followWorkspaceLink, readWorkspaceRoute, routeHref, type CardLocation, type WorkspaceRoute } from "./routes";
import { StructuredImporter } from "./StructuredImporter";
import { commentTime, compactAge } from "./time";
import { STATUSES, STATUS_LABEL, type Board, type Card, type Project, type Status } from "./types";
import { EMPTY_BOARD, PENDING_BOARD, useWorkspace, type BoardRead } from "./useWorkspace";
import { useWorkspaceSync, type View } from "./useWorkspaceSync";

const NARROW_NAVIGATION = "(max-width: 680px)";
const CLOSED_BOARD_SEARCH = { open: false, filters: EMPTY_BOARD_FILTERS };

function cardListRoute(project: string, location: CardLocation, lane?: string): WorkspaceRoute {
  return location === "archive" ? { type: "archive", project } : { type: "board", project, lane };
}

export function App() {
  const { connection, draftToken, setDraftToken, signIn, disconnect, invalidate } = useOwnerConnection();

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
          signIn();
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
  const { disconnect, disconnecting, disconnectError } = useOwnerDisconnect(access, onDisconnect);
  const api = useMemo(() => new NagareApi(access), [access]);
  const workspace = useWorkspace(api);
  const routeRef = useRef(route);
  const pendingDetailClose = useRef(false);
  const previouslyVisibleCard = useRef<WorkspaceRoute | null>(null);
  const visibleCollection = useRef<{ type: CardLocation; project: string } | null>(null);
  routeRef.current = route;

  const routeProject = "project" in route ? route.project : null;
  const cardId = route.type === "card" ? route.cardId : null;
  const activeCard = routeProject && cardId ? workspace.boards[routeProject]?.cards.find((card) => card.id === cardId) : undefined;
  const archivedCard = routeProject && cardId ? workspace.archives[routeProject]?.cards.find((card) => card.id === cardId) : undefined;
  const currentCollection = visibleCollection.current;
  const storedLocation = currentCollection && currentCollection.project === routeProject
    ? currentCollection.type === "board" && activeCard ? "board"
      : currentCollection.type === "archive" && archivedCard ? "archive" : undefined
    : undefined;
  const location = route.type === "card" ? route.location ?? storedLocation : route.type;
  const routeLane = "lane" in route ? route.lane : undefined;
  const view: View = routeProject && location === "board" ? { type: "board", project: routeProject, lane: routeLane }
    : routeProject && location === "archive" ? { type: "archive", project: routeProject }
    : route.type === "changelog" ? { type: "changelog" } : { type: "needs" };
  const ownerMenu = useRef<HTMLDetailsElement>(null);
  const ownerMenuTrigger = useRef<HTMLElement>(null);
  const projectToolsTrigger = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    visibleCollection.current = routeProject && (location === "board" || location === "archive")
      ? { type: location, project: routeProject } : null;
  }, [location, routeProject]);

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
    void workspace.loadProjects().then((loaded) => {
      if (!active || !loaded) return;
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

  useWorkspaceSync(api, authenticated,
    view.type === "board" || view.type === "archive" ? view
      : route.type === "needs" ? { type: "needs" } : { type: "background" },
    workspace, onInvalid);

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

  if (!authenticated) return <Connecting />;

  const currentBoard = view.type === "board" ? workspace.boards[view.project] ?? EMPTY_BOARD : EMPTY_BOARD;
  const currentBoardRead = view.type === "board" ? workspace.boardReads[view.project] ?? PENDING_BOARD : PENDING_BOARD;
  const currentArchive = view.type === "archive" ? workspace.archives[view.project] ?? EMPTY_BOARD : EMPTY_BOARD;
  const currentProject = workspace.projects.find((project) => project.slug === routeProject);
  const routeError = route.type === "missing" ? "This Nagare page could not be found."
    : routeProject && !currentProject ? "This board is unavailable."
    : cardReadError?.route === route ? cardReadError.message : null;
  const loadingCard = route.type === "card" && !location && !routeError;
  const openRequests = workspace.projects.reduce((total, project) => total + (workspace.attentionCounts[project.slug] ?? 0), 0);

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
          <ProjectCreator api={api} onCreated={(project) => {
            void workspace.loadProjects("changed").then((loaded) => {
              if (loaded) selectProject(project.slug);
            }).catch(() => undefined);
          }} />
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
            onRefreshBoard={() => workspace.refreshBoard(currentProject.slug)}
            onCardAdded={(card) => workspace.storeCreatedCard(currentProject.slug, card)}
            onCardUpdated={(card) => workspace.storeUpdatedCard(currentProject.slug, card)}
            onCardArchived={(card) => {
              workspace.storeMembershipChange(currentProject.slug, card);
              closeCard(currentProject.slug, "board", card.id);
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
              workspace.storeMembershipChange(currentProject.slug, card);
              closeCard(currentProject.slug, "archive", card.id);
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
        onBoardChanged={() => void workspace.refreshBoard(projectToolsProject.slug)} />}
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
  onOpenArchive, onOpenTools, onRefreshBoard, onCardAdded, onCardUpdated, onCardArchived, onError }: {
  api: NagareApi; project: Project; board: Board; boardRead: BoardRead; focusLane?: string; selectedCard: Card | null; suspendCardModal: boolean;
  onSelect: (card: Card) => void; onCloseDetails: () => void; onOpenLane: (lane: string) => void; onShowAllLanes: () => void;
  onOpenArchive: () => void; onOpenTools: (trigger: HTMLElement) => void; onRefreshBoard: () => Promise<void>;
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
  const optionsTrigger = useRef<HTMLElement>(null);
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
  const cutoffs = useMemo(() => ({
    changed: boardCutoff(search.filters.changed, filterTime),
    unchanged: boardCutoff(search.filters.unchanged, filterTime),
  }), [search.filters.changed, search.filters.unchanged, filterTime]);
  const filterCount = boardFilterCount(search.filters, cutoffs);
  const matchingCards = useMemo(() => filterCount ? filterBoardCards(board.cards, search.filters, cutoffs) : undefined,
    [board.cards, search.filters, cutoffs, filterCount]);
  const matchingCount = focusLane === undefined ? matchingCards?.length : matchingCards?.filter((card) => card.lane === focusLane).length;
  const tagChoices = useMemo(() => boardTagChoices(board.cards), [board.cards]);
  const timeFilterActive = cutoffs.changed !== null || cutoffs.unchanged !== null;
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
    if (document.activeElement === document.body) optionsTrigger.current?.focus();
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
      if (reconcileRanks) await onRefreshBoard();
      else onCardUpdated(saved);
    } catch (error) {
      if (reconcileRanks && error instanceof ApiError && error.status === 409) await onRefreshBoard();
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
            if (!boardRead.retrying) void onRefreshBoard();
          }}>Retry loading board</button>
        </> : <p role="status">Loading board…</p>}
      </div> : (
      <div className="board-main">
        <BoardToolbar projectName={project.name} cardCount={cardCount} laneCount={lanes.length}
          search={{ panelId: searchId, expanded: search.open, count: filterCount, trigger: searchTrigger,
            onToggle: () => {
              focusSearchTitle.current = !search.open;
              updateSearch({ ...search, open: !search.open });
            },
            onClear: () => {
              updateSearch({ ...search, filters: EMPTY_BOARD_FILTERS });
              searchTrigger.current?.focus();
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
          onCreate={() => { setShowImport(null); setShowCreate(true); }} optionsTrigger={optionsTrigger}
          onImport={(kind) => { setShowCreate(false); setShowImport(kind); }}
          onExport={() => void downloadExport()} exportBusy={exportBusy}
          archiveHref={archiveHref(project.slug)} onOpenArchive={onOpenArchive} />
        <div className="board-inline-tools">
          {boardRead.error && <div className="error-banner">
            <span role="alert">Could not refresh this board. {boardRead.error}</span>
            <button type="button" aria-disabled={boardRead.retrying} onClick={() => {
              if (!boardRead.retrying) void onRefreshBoard();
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
          {showImport === "markdown" && <MarkdownImporter key={`import:${project.slug}`} api={api} project={project.slug} onImported={(shouldRestoreFocus) => { onRefreshBoard(); if (shouldRestoreFocus) optionsTrigger.current?.focus(); }} onCancel={() => { restoreImportFocus.current = true; setShowImport(null); }} />}
          {showImport === "json" && <StructuredImporter key={`json-import:${project.slug}`} api={api} project={project.slug} onImported={onRefreshBoard} onCancel={() => { restoreImportFocus.current = true; setShowImport(null); }} />}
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
        onOpenCard={onSelect} onUpdated={onCardUpdated} onBoardChanged={onRefreshBoard} onArchived={(card) => {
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

function Changelog() {
  return (
    <section className="changelog-page">
      <header className="page-heading"><div><h1>Changelog</h1><p>What changed in Nagare.</p></div></header>
      <article><span>0.18.0</span><h2>Search by ID and inactivity</h2><p>Find a card by its exact ID or filter for cards that have gone quiet. Status history bars use the configured column colors, and Group by lane has its own icon.</p></article>
      <article><span>0.17.0</span><h2>Compact board search and agent attribution</h2><p>Search keeps matches in view on narrow boards. More groups board actions, and the Changes panel identifies the managed agent credential behind new activity.</p></article>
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
