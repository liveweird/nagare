import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { NagareApi } from "./api";
import { BoardGrid } from "./BoardGrid";
import { AttentionIcon, ChevronIcon, HistoryIcon, MenuIcon, PlusIcon, QuestionIcon, UserIcon } from "./icons";
import { Logo } from "./logo";
import { STATUSES, STATUS_LABEL, type Board, type Card, type Project, type Status } from "./types";

type View = { type: "needs" } | { type: "board"; project: string } | { type: "changelog" };

const EMPTY_BOARD: Board = { cards: [] };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

export function compactAge(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return null;
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function replaceCard(board: Board, card: Card): Board {
  return { cards: board.cards.map((current) => current.id === card.id ? card : current) };
}

function useWorkspace(api: NagareApi | null) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [boards, setBoards] = useState<Record<string, Board>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSequences = useRef<Record<string, number>>({});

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
    try {
      const board = await api.board(slug);
      if (requestSequences.current[slug] !== sequence) return;
      setBoards((current) => ({ ...current, [slug]: board }));
      setError(null);
    } catch (reason) {
      if (requestSequences.current[slug] === sequence) setError(errorMessage(reason));
    }
  }, [api]);

  const loadAllBoards = useCallback(async (items = projects) => {
    await Promise.all(items.map((project) => loadBoard(project.slug)));
  }, [loadBoard, projects]);

  const updateCard = useCallback((project: string, card: Card) => {
    setBoards((current) => ({ ...current, [project]: replaceCard(current[project] ?? EMPTY_BOARD, card) }));
  }, []);

  const addCard = useCallback((project: string, card: Card) => {
    setBoards((current) => ({ ...current, [project]: { cards: [...(current[project]?.cards ?? []), card] } }));
  }, []);

  return { projects, boards, loading, error, setError, loadProjects, loadBoard, loadAllBoards, updateCard, addCard };
}

export function App() {
  const [token, setToken] = useState("");
  const [draftToken, setDraftToken] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);

  if (token) {
    return (
      <WorkspaceApp
        key={token}
        token={token}
        onDisconnect={() => { setToken(""); setDraftToken(""); setAuthError(null); }}
        onInvalid={(message) => { setToken(""); setAuthError(message); }}
      />
    );
  }

  return (
    <main className="connect-page">
      <section className="connect-panel" aria-labelledby="connect-title">
        <div className="connect-brand"><Logo size={42} /><span>Nagare</span></div>
        <h1 id="connect-title">Keep the work moving</h1>
        <p>Connect to your local board with its owner token.</p>
        <form onSubmit={(event) => { event.preventDefault(); if (draftToken.trim()) { setAuthError(null); setToken(draftToken.trim()); } }}>
          <label htmlFor="owner-token">Owner token</label>
          <input id="owner-token" type="password" autoComplete="current-password" value={draftToken} onChange={(event) => setDraftToken(event.currentTarget.value)} required autoFocus />
          <button type="submit" className="primary-button">Open Nagare</button>
        </form>
        {authError && <p className="form-error" role="alert">{authError}</p>}
        <p className="privacy-note">The token stays in this browser tab.</p>
      </section>
    </main>
  );
}

function WorkspaceApp({ token, onDisconnect, onInvalid }: { token: string; onDisconnect: () => void; onInvalid: (message: string) => void }) {
  const [railOpen, setRailOpen] = useState(false);
  const [view, setView] = useState<View>({ type: "needs" });
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const api = useMemo(() => new NagareApi(token), [token]);
  const workspace = useWorkspace(api);

  useEffect(() => {
    void workspace.loadProjects().then((items) => {
      setAuthenticated(true);
      if (items.length > 0) {
        setView({ type: "board", project: items[0].slug });
        void workspace.loadBoard(items[0].slug);
      }
    }).catch((error) => onInvalid(errorMessage(error)));
  // The workspace callbacks only change when the API identity changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const refreshView = useCallback(() => {
    if (view.type === "board") void workspace.loadBoard(view.project);
    if (view.type === "needs") void workspace.loadAllBoards();
  }, [view, workspace.loadBoard, workspace.loadAllBoards]);

  useEffect(() => {
    if (!authenticated) return;
    const refresh = () => {
      if (document.visibilityState === "visible") refreshView();
    };
    const timer = window.setInterval(refresh, 5_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [authenticated, refreshView]);

  const selectProject = (slug: string) => {
    setView({ type: "board", project: slug });
    setSelectedCardId(null);
    setRailOpen(false);
    void workspace.loadBoard(slug);
  };

  const openNeeds = () => {
    setView({ type: "needs" });
    setSelectedCardId(null);
    setRailOpen(false);
    void workspace.loadAllBoards();
  };

  if (!authenticated) {
    return (
      <main className="connect-page">
        <section className="connect-panel" aria-label="Connecting to Nagare">
          <div className="connect-brand"><Logo size={42} /><span>Nagare</span></div>
          <p role="status">Checking owner access…</p>
        </section>
      </main>
    );
  }

  const currentBoard = view.type === "board" ? workspace.boards[view.project] ?? EMPTY_BOARD : EMPTY_BOARD;
  const selectedCard = selectedCardId ? currentBoard.cards.find((card) => card.id === selectedCardId) ?? null : null;
  const currentProject = view.type === "board" ? workspace.projects.find((project) => project.slug === view.project) : null;
  const openRequests = Object.values(workspace.boards).flatMap((board) => board.cards).filter((card) => card.attention).length;

  return (
    <div className="app-shell" data-rail-open={railOpen || undefined}>
      <a className="skip-link" href="#workspace">Skip to board</a>
      <header className="topbar">
        <button className="icon-button" aria-label={railOpen ? "Collapse navigation" : "Expand navigation"} aria-controls="nagare-navigation" aria-expanded={railOpen}
          onClick={() => setRailOpen((open) => !open)}><MenuIcon /></button>
        <div className="brand"><Logo size={26} /><strong>Nagare</strong></div>
        <div className="topbar-context">
          {currentProject ? <><span className="context-divider" /> <span>{currentProject.name}</span></> : null}
        </div>
        <details className="account-menu">
          <summary aria-label="Owner details"><UserIcon /><span>Owner</span></summary>
          <div className="account-popover">
            <strong>Local owner</strong>
            <span>Connected to this Nagare instance</span>
            <button onClick={onDisconnect}>Disconnect</button>
          </div>
        </details>
      </header>

      <nav id="nagare-navigation" className="project-rail" aria-label="Nagare navigation">
        <button className={view.type === "needs" ? "rail-link active" : "rail-link"} onClick={openNeeds} aria-label={openRequests ? `Needs you, ${openRequests} open requests` : "Needs you"} title="Needs you" aria-current={view.type === "needs" ? "page" : undefined}>
          <AttentionIcon /><span>Needs you</span>
          {openRequests > 0 && <span className="rail-count" aria-hidden="true">{openRequests}</span>}
        </button>
        <div className="rail-projects" aria-label="Projects">
          {workspace.projects.map((project) => (
            <button key={project.slug} className={view.type === "board" && view.project === project.slug ? "project-link active" : "project-link"} onClick={() => selectProject(project.slug)} aria-label={project.name} aria-current={view.type === "board" && view.project === project.slug ? "page" : undefined} title={project.name}>
              <span className="project-monogram">{project.name.slice(0, 1).toUpperCase()}</span><span>{project.name}</span>
            </button>
          ))}
        </div>
        <ProjectCreator api={api} onCreated={async (project) => { await workspace.loadProjects(); selectProject(project.slug); }} onError={(error) => workspace.setError(errorMessage(error))} />
        <button className={view.type === "changelog" ? "rail-link active changelog-link" : "rail-link changelog-link"} onClick={() => { setView({ type: "changelog" }); setRailOpen(false); }} aria-label="Changelog" title="Changelog">
          <HistoryIcon /><span>Changelog</span>
        </button>
      </nav>
      {railOpen && <button className="rail-scrim" aria-label="Close navigation" onClick={() => setRailOpen(false)} />}

      <main id="workspace" className="workspace" tabIndex={-1}>
        {workspace.error && <div className="error-banner" role="alert"><span>{workspace.error}</span><button onClick={() => workspace.setError(null)}>Dismiss</button></div>}
        {view.type === "needs" && <NeedsYou projects={workspace.projects} boards={workspace.boards} onOpen={(project, card) => { selectProject(project); setSelectedCardId(card.id); }} />}
        {view.type === "changelog" && <Changelog />}
        {view.type === "board" && currentProject && (
          <BoardView
            api={api}
            project={currentProject}
            board={currentBoard}
            selectedCard={selectedCard}
            onSelect={(card) => setSelectedCardId(card.id)}
            onCloseDetails={() => setSelectedCardId(null)}
            onCardAdded={(card) => { workspace.addCard(currentProject.slug, card); void workspace.loadBoard(currentProject.slug); }}
            onCardUpdated={(card) => { workspace.updateCard(currentProject.slug, card); void workspace.loadBoard(currentProject.slug); }}
            onError={(error) => workspace.setError(errorMessage(error))}
          />
        )}
        {workspace.loading && workspace.projects.length === 0 && <div className="loading-state" role="status">Loading projects…</div>}
      </main>
    </div>
  );
}

function ProjectCreator({ api, onCreated, onError }: { api: NagareApi; onCreated: (project: Project) => void; onError: (error: unknown) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const project = await api.createProject({ name: name.trim(), slug: slug.trim() });
      setName(""); setSlug(""); setOpen(false); onCreated(project);
    } catch (error) {
      onError(error);
    }
  };
  return open ? (
    <form className="rail-create-form" onSubmit={(event) => void submit(event)}>
      <label>Name<input value={name} onChange={(event) => { setName(event.currentTarget.value); if (!slug) setSlug(event.currentTarget.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")); }} required /></label>
      <label>Slug<input value={slug} onChange={(event) => setSlug(event.currentTarget.value)} pattern="[a-z0-9-]+" required /></label>
      <div><button type="submit">Create</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  ) : <button className="rail-link new-project" onClick={() => setOpen(true)} aria-label="New project" title="New project"><PlusIcon /><span>New project</span></button>;
}

function NeedsYou({ projects, boards, onOpen }: { projects: Project[]; boards: Record<string, Board>; onOpen: (project: string, card: Card) => void }) {
  const cards = projects.flatMap((project) => (boards[project.slug]?.cards ?? []).filter((card) => card.attention).map((card) => ({ project, card })));
  return (
    <section className="needs-view">
      <header className="page-heading"><div><h1>Needs you</h1><p>Questions and blockers across every project.</p></div><span className="heading-count">{cards.length}</span></header>
      {cards.length === 0 ? <div className="empty-state"><AttentionIcon /><h2>The current is clear</h2><p>No work is waiting for your attention.</p></div> : (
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

function BoardView({ api, project, board, selectedCard, onSelect, onCloseDetails, onCardAdded, onCardUpdated, onError }: {
  api: NagareApi; project: Project; board: Board; selectedCard: Card | null;
  onSelect: (card: Card) => void; onCloseDetails: () => void; onCardAdded: (card: Card) => void; onCardUpdated: (card: Card) => void; onError: (error: unknown) => void;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const lanes = useMemo(() => Array.from(new Set(board.cards.map((card) => card.lane))).sort((a, b) => a.localeCompare(b)), [board.cards]);
  return (
    <section className={selectedCard ? "board-layout details-open" : "board-layout"}>
      <div className="board-main">
        <header className="board-toolbar">
          <div><h1>{project.name}</h1><p>{board.cards.length} cards · {lanes.length || 1} lanes</p></div>
          <button className="primary-button compact" onClick={() => setShowCreate(true)}><PlusIcon /> Add card</button>
        </header>
        {showCreate && <CardCreator api={api} project={project.slug} lanes={lanes} onCreated={(card) => { onCardAdded(card); setShowCreate(false); onSelect(card); }} onCancel={() => setShowCreate(false)} onError={onError} />}
        <BoardGrid key={project.slug} projectName={project.name} cards={board.cards} lanes={lanes}
          renderCard={(card) => <BoardCard card={card} selected={card.id === selectedCard?.id} onSelect={onSelect} />} />
      </div>
      {selectedCard && <CardDetails api={api} project={project.slug} card={selectedCard} board={board} onUpdated={onCardUpdated} onClose={onCloseDetails} onError={onError} />}
    </section>
  );
}

function BoardCard({ card, selected, onSelect }: { card: Card; selected: boolean; onSelect: (card: Card) => void }) {
  const statusAge = compactAge(card.statusSince);
  const updatedAt = card.updatedAt ? Date.parse(card.updatedAt) : Number.NaN;
  const recentlyUpdated = Number.isFinite(updatedAt) && Date.now() - updatedAt < 60 * 60 * 1_000;
  return (
    <article className={selected ? "board-card selected" : "board-card"}>
      <button className="card-link" onClick={() => onSelect(card)} aria-label={`Open ${card.title}`}><span>{card.title}</span></button>
      <footer>
        {card.attention && <span className={card.attention.blocking ? "attention-pill blocking" : "attention-pill"}>
          {card.attention.blocking ? <AttentionIcon /> : <QuestionIcon />}
          {card.attention.blocking ? "Blocked" : card.attention.requestedBy === "agent" ? "Question" : "Attention"}
        </span>}
        <span className="card-recency">
          {recentlyUpdated && <span className="recent-dot" title="Updated within the last hour"><span className="sr-only">Recently updated. </span></span>}
          {statusAge && <span title={`In ${STATUS_LABEL[card.status].toLowerCase()} since ${card.statusSince}`}>In status {statusAge}</span>}
        </span>
      </footer>
    </article>
  );
}

function CardCreator({ api, project, lanes, onCreated, onCancel, onError }: { api: NagareApi; project: string; lanes: string[]; onCreated: (card: Card) => void; onCancel: () => void; onError: (error: unknown) => void }) {
  const [title, setTitle] = useState("");
  const [lane, setLane] = useState(lanes[0] ?? "General");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try { onCreated(await api.createCard(project, { title: title.trim(), lane: lane.trim() || "General" })); } catch (error) { onError(error); }
  };
  return (
    <form className="quick-create" onSubmit={(event) => void submit(event)}>
      <label>Card title<input value={title} onChange={(event) => setTitle(event.currentTarget.value)} autoFocus required /></label>
      <label>Lane<input list="known-lanes" value={lane} onChange={(event) => setLane(event.currentTarget.value)} required /><datalist id="known-lanes">{lanes.map((item) => <option value={item} key={item} />)}</datalist></label>
      <button className="primary-button" type="submit">Create card</button><button type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function CardDetails({ api, project, card, board, onUpdated, onClose, onError }: { api: NagareApi; project: string; card: Card; board: Board; onUpdated: (card: Card) => void; onClose: () => void; onError: (error: unknown) => void }) {
  const [status, setStatus] = useState<Status>(card.status);
  const [beforeCardId, setBeforeCardId] = useState("");
  const [question, setQuestion] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { setStatus(card.status); setBeforeCardId(""); }, [card.id, card.status]);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [card.id]);
  const run = async (action: () => Promise<Card>): Promise<boolean> => {
    setBusy(true);
    try {
      onUpdated(await action());
      return true;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const targetCards = board.cards.filter((candidate) => candidate.status === status && candidate.id !== card.id).sort((a, b) => a.rank - b.rank);
  return (
    <aside className="card-details" aria-label={`Card details: ${card.title}`} onKeyDown={(event) => {
      if (event.key === "Escape") onClose();
    }}>
      <header><div><span>{card.lane}</span><h2 ref={heading} tabIndex={-1}>{card.title}</h2></div><button className="close-button" onClick={onClose} aria-label="Close card details">×</button></header>
      {card.attention && (
        <section className={card.attention.blocking ? "attention-panel blocking" : "attention-panel"}>
          <strong><AttentionIcon />{card.attention.blocking ? "Blocking question" : "Attention requested"}</strong>
          <p>{card.attention.question}</p>
          <form onSubmit={(event) => { event.preventDefault(); void run(() => api.resolveAttention(project, card, answer.trim())).then((succeeded) => { if (succeeded) setAnswer(""); }); }}>
            <label>Your answer<textarea value={answer} onChange={(event) => setAnswer(event.currentTarget.value)} rows={3} required /></label>
            <button className="primary-button" disabled={busy}>Answer and resolve</button>
          </form>
        </section>
      )}
      {card.lastAnswer && <section className="last-answer"><span>Latest answer</span><p>{card.lastAnswer}</p></section>}
      <section className="details-section">
        <h3>Position</h3>
        <form onSubmit={(event) => { event.preventDefault(); void run(() => api.moveCard(project, card, status, beforeCardId || undefined)); }}>
          <label>Status<select value={status} onChange={(event) => { setStatus(event.currentTarget.value as Status); setBeforeCardId(""); }}>{STATUSES.map((item) => <option value={item} key={item}>{STATUS_LABEL[item]}</option>)}</select></label>
          <label>Place before<select value={beforeCardId} onChange={(event) => setBeforeCardId(event.currentTarget.value)}><option value="">End of column</option>{targetCards.map((candidate) => <option value={candidate.id} key={candidate.id}>{candidate.title}</option>)}</select></label>
          <button disabled={busy}>Move card</button>
        </form>
      </section>
      {!card.attention && (
        <section className="details-section">
          <h3>Request attention</h3>
          <form onSubmit={(event) => { event.preventDefault(); void run(() => api.requestAttention(project, card, question.trim(), blocking)).then((succeeded) => { if (succeeded) setQuestion(""); }); }}>
            <label>Question or issue<textarea value={question} onChange={(event) => setQuestion(event.currentTarget.value)} rows={3} required /></label>
            <label className="checkbox-label"><input type="checkbox" checked={blocking} onChange={(event) => setBlocking(event.currentTarget.checked)} /> Work cannot continue</label>
            <button disabled={busy}>Request attention</button>
          </form>
        </section>
      )}
      <footer className="card-metadata"><span>Card {card.id}</span><span>Version {card.version}</span></footer>
    </aside>
  );
}

function Changelog() {
  return (
    <section className="changelog-page">
      <header className="page-heading"><div><h1>Changelog</h1><p>What changed in Nagare.</p></div></header>
      <article><span>0.1.0</span><h2>The first current</h2><p>A compact project board, attention handoffs, owner inbox, and agent-ready API.</p></article>
    </section>
  );
}
