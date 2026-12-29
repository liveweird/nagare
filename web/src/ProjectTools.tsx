import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, type NagareApi } from "./api";
import { COLUMN_COLORS, resetColumnColors, setColumnColor, useColumnColors } from "./columnColors";
import { STATUSES, STATUS_LABEL, type ActivityEvent, type Card, type CardSearchResult, type LanesState, type Project, type ProjectOverview, type Status } from "./types";

const TOOL_TABS = { overview: "Overview", search: "Search", changes: "Changes", lanes: "Lanes", columns: "Column colors" } as const;
type ToolView = keyof typeof TOOL_TABS;

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function timestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value;
}

export function activityKindLabel(kind: string): string {
  const words = kind.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Activity";
}

export function ProjectTools({ api, project, cards, initialView = "overview", onClose, onOpenCard, onBoardChanged }: {
  api: NagareApi;
  project: Project;
  cards: Card[];
  initialView?: ToolView;
  onClose: () => void;
  onOpenCard: (cardId: string, archived?: boolean) => void;
  onBoardChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [view, setView] = useState<ToolView>(initialView);

  useEffect(() => { dialog.current?.showModal(); }, []);

  return (
    <dialog ref={dialog} className="project-tools-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }} onClose={onClose}>
      <header>
        <div><h2 id={titleId}>{project.name} tools</h2><p>Browse the project and configure its board.</p></div>
        <button type="button" className="close-button" aria-label="Close project tools" onClick={onClose}>×</button>
      </header>
      <nav className="project-tools-tabs" aria-label="Project tools">
        {(Object.keys(TOOL_TABS) as ToolView[]).map((item) => (
          <button key={item} type="button" aria-current={view === item ? "page" : undefined} onClick={() => setView(item)}>
            {TOOL_TABS[item]}
          </button>
        ))}
      </nav>
      <div className="project-tools-body">
        {view === "overview" && <OverviewPanel api={api} project={project.slug} onShowChanges={() => setView("changes")} />}
        {view === "search" && <SearchPanel api={api} project={project.slug} onOpenCard={onOpenCard} />}
        {view === "changes" && <ChangesPanel api={api} project={project.slug} onOpenCard={onOpenCard} />}
        {view === "lanes" && <LanesPanel api={api} project={project.slug} cards={cards} onBoardChanged={onBoardChanged} />}
        {view === "columns" && <ColumnColorsPanel project={project.slug} />}
      </div>
    </dialog>
  );
}

function ColumnColorsPanel({ project }: { project: string }) {
  const colors = useColumnColors(project);
  const heading = useId();
  return (
    <section className="tools-panel" aria-labelledby={heading}>
      <h3 id={heading}>Status column colors</h3>
      <p className="empty-copy">Saved for this board in this browser.</p>
      <div className="column-color-fields">
        {STATUSES.map((status) => (
          <label className="column-color-field" key={status}>
            <span><span className={`column-color-swatch status-${status}`} data-column-color={colors[status]} aria-hidden="true" />{STATUS_LABEL[status]}</span>
            <select value={colors[status] ?? "default"} onChange={(event) => setColumnColor(project, status, event.currentTarget.value)}>
              <option value="default">Default</option>
              {Object.entries(COLUMN_COLORS).map(([color, label]) => <option value={color} key={color}>{label}</option>)}
            </select>
          </label>
        ))}
      </div>
      <button type="button" onClick={() => resetColumnColors(project)}>Reset column colors</button>
    </section>
  );
}

function OverviewPanel({ api, project, onShowChanges }: { api: NagareApi; project: string; onShowChanges: () => void }) {
  const [overview, setOverview] = useState<ProjectOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void api.overview(project).then(setOverview).catch((reason) => setError(message(reason))); }, [api, project]);
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!overview) return <p role="status">Loading overview…</p>;
  return (
    <section className="tools-panel" aria-labelledby="project-overview-heading">
      <h3 id="project-overview-heading">Overview</h3>
      <div className="overview-metrics">
        <div><strong>{overview.totalCards}</strong><span>Active cards</span></div>
        <div><strong>{overview.attentionCount}</strong><span>Need attention</span></div>
        <div><strong>{overview.blockedCount}</strong><span>Blocked</span></div>
        <div><strong>{overview.recentCount}</strong><span>Recent</span></div>
      </div>
      <div className="overview-columns">
        <section><h4>By status</h4><ul>{overview.byStatus.map((item) => <li key={item.status}><span>{STATUS_LABEL[item.status]}</span><strong>{item.count}</strong></li>)}</ul></section>
        <section><h4>By lane</h4><ul>{overview.lanes.map((item) => <li key={item.name}><span>{item.name}</span><strong>{item.count}</strong></li>)}</ul></section>
      </div>
      <button type="button" onClick={onShowChanges}>Browse recent changes</button>
    </section>
  );
}

function SearchPanel({ api, project, onOpenCard }: { api: NagareApi; project: string; onOpenCard: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<Status | "">("");
  const [lane, setLane] = useState("");
  const [tag, setTag] = useState("");
  const [results, setResults] = useState<CardSearchResult[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const submittedFilters = useRef<{ q?: string; status?: Status; lane?: string; tag?: string } | null>(null);
  const search = async (before?: string) => {
    if (pending.current) return;
    const filters = before && submittedFilters.current
      ? submittedFilters.current
      : { q: q.trim() || undefined, status: status || undefined, lane: lane.trim() || undefined, tag: tag.trim() || undefined };
    pending.current = true;
    setBusy(true); setError(null);
    if (!before) setNextBefore(null);
    try {
      const page = await api.searchCards(project, { ...filters, before, limit: 30 });
      setResults((current) => before ? [...current, ...page.cards] : page.cards);
      if (!before) submittedFilters.current = filters;
      setNextBefore(page.nextBefore); setSearched(true);
    } catch (reason) { setError(message(reason)); }
    finally { pending.current = false; setBusy(false); }
  };
  return (
    <section className="tools-panel" aria-labelledby="project-search-heading">
      <h3 id="project-search-heading">Search cards</h3>
      <form className="project-search-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void search(); }}>
        <label>Keywords<input type="search" value={q} onChange={(event) => setQ(event.currentTarget.value)} placeholder="Title, text, or external ID" autoFocus /></label>
        <label>Status<select value={status} onChange={(event) => setStatus(event.currentTarget.value as Status | "")}><option value="">Any status</option>{STATUSES.map((item) => <option key={item} value={item}>{STATUS_LABEL[item]}</option>)}</select></label>
        <label>Lane<input value={lane} onChange={(event) => setLane(event.currentTarget.value)} /></label>
        <label>Tag<input value={tag} onChange={(event) => setTag(event.currentTarget.value)} /></label>
        <button className="primary-button" aria-disabled={busy}>{busy ? "Searching…" : "Search"}</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {searched && results.length === 0 && <p className="empty-copy">No cards matched these filters.</p>}
      <ul className="tools-result-list">{results.map((card) => <li key={card.id}>
        <button type="button" onClick={() => onOpenCard(card.id)}><strong>{card.title}</strong><span>{card.lane} · {STATUS_LABEL[card.status]}</span></button>
        <span>{card.blocked ? "Blocked" : card.needsAttention ? "Needs attention" : `${card.commentCount} comments`}</span>
      </li>)}</ul>
      {nextBefore && <button type="button" aria-disabled={busy} onClick={() => void search(nextBefore)}>More results</button>}
    </section>
  );
}

function ChangesPanel({ api, project, onOpenCard }: { api: NagareApi; project: string; onOpenCard: (id: string, archived?: boolean) => void }) {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const load = async (before?: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(null);
    try {
      const page = await api.activity(project, { before, limit: 30 });
      setEvents((current) => before ? [...current, ...page.events] : page.events);
      setNextBefore(page.nextBefore);
    } catch (reason) { setError(message(reason)); }
    finally { pending.current = false; setBusy(false); }
  };
  useEffect(() => { void load(); /* one initial page per mount */ /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [api, project]);
  return (
    <section className="tools-panel" aria-labelledby="project-changes-heading">
      <div className="tools-heading"><h3 id="project-changes-heading">Changes</h3><button type="button" aria-disabled={busy} onClick={() => void load()}>Refresh changes</button></div>
      {busy && events.length === 0 && <p role="status">Loading changes…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!busy && !error && events.length === 0 && <p className="empty-copy">No project activity yet.</p>}
      <ol className="activity-list">{events.map((event) => <li key={event.id}>
        <div><strong>{activityKindLabel(event.kind)}{event.title ? ` · ${event.title}` : ""}</strong><span>{event.actor} · <time dateTime={event.createdAt}>{timestamp(event.createdAt)}</time>{event.archived ? " · Archived" : ""}</span></div>
        <p>{event.detail}</p>
        {event.cardId && <button type="button" onClick={() => onOpenCard(event.cardId!, event.archived)}>Open {event.archived ? "archived card" : "card"}</button>}
      </li>)}</ol>
      {nextBefore && <button type="button" aria-disabled={busy} onClick={() => void load(nextBefore)}>Older changes</button>}
    </section>
  );
}

function LanesPanel({ api, project, cards, onBoardChanged }: { api: NagareApi; project: string; cards: Card[]; onBoardChanged: () => void }) {
  const [state, setState] = useState<LanesState | null>(null);
  const [sourceChoice, setSource] = useState("");
  const [targetChoice, setTarget] = useState("");
  const [beforeChoice, setBeforeLane] = useState("");
  const [newLane, setNewLane] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lanes = state?.lanes ?? [];
  const source = lanes.includes(sourceChoice) ? sourceChoice : lanes[0] ?? "";
  const target = targetChoice !== source && lanes.includes(targetChoice) ? targetChoice : "";
  const beforeLane = beforeChoice !== source && lanes.includes(beforeChoice) ? beforeChoice : "";
  const load = async () => {
    setError(null);
    try {
      setState(await api.lanes(project));
    } catch (reason) { setError(message(reason)); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [api, project]);
  const write = async (action: (current: LanesState) => Promise<LanesState>) => {
    if (!state || busy) return;
    setBusy(true); setError(null);
    try { setState(await action(state)); setSelected(new Set()); onBoardChanged(); }
    catch (reason) { setError(reason instanceof ApiError && reason.status === 409 ? "The lanes changed. Your selections were kept; reload lanes and try again." : message(reason)); }
    finally { setBusy(false); }
  };
  const sourceCards = cards.filter((card) => card.lane === source);
  return (
    <section className="tools-panel lane-tools" aria-labelledby="project-lanes-heading">
      <div className="tools-heading"><div><h3 id="project-lanes-heading">Lanes</h3><p>Order, combine, or split active project lanes.</p></div><button type="button" aria-disabled={busy} onClick={() => void load()}>Reload lanes</button></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!state ? <p role="status">Loading lanes…</p> : <>
        <ol className="lane-order-list">{state.lanes.map((lane) => <li key={lane}>{lane}</li>)}</ol>
        <form onSubmit={(event) => { event.preventDefault(); if (source) void write((current) => api.reorderLane(project, { lane: source, ...(beforeLane ? { beforeLane } : {}), expectedRevision: current.revision })); }}>
          <h4>Reorder a lane</h4>
          <label>Lane<select value={source} onChange={(event) => { setSource(event.currentTarget.value); setSelected(new Set()); }}>{state.lanes.map((lane) => <option key={lane}>{lane}</option>)}</select></label>
          <label>Place before<select value={beforeLane} onChange={(event) => setBeforeLane(event.currentTarget.value)}><option value="">End of lanes</option>{state.lanes.filter((lane) => lane !== source).map((lane) => <option key={lane}>{lane}</option>)}</select></label>
          <button aria-disabled={busy || !source}>Reorder lane</button>
        </form>
        <form onSubmit={(event) => { event.preventDefault(); if (target && target !== source) void write((current) => api.mergeLane(project, { source, target, expectedRevision: current.revision })); }}>
          <h4>Merge lanes</h4>
          <label>Source lane<select value={source} onChange={(event) => { setSource(event.currentTarget.value); setSelected(new Set()); }}>{state.lanes.map((lane) => <option key={lane}>{lane}</option>)}</select></label>
          <label>Target lane<select value={target} onChange={(event) => setTarget(event.currentTarget.value)} required><option value="">Choose target</option>{state.lanes.filter((lane) => lane !== source).map((lane) => <option key={lane}>{lane}</option>)}</select></label>
          <button aria-disabled={busy || !target || target === source}>Merge lane</button>
        </form>
        <form onSubmit={(event) => { event.preventDefault(); if (source && selected.size > 0 && newLane.trim()) void write((current) => api.splitLane(project, { source, lane: newLane.trim(), cardIds: Array.from(selected), expectedRevision: current.revision })); }}>
          <h4>Split cards into a new lane</h4>
          <label>Source lane<select value={source} onChange={(event) => { setSource(event.currentTarget.value); setSelected(new Set()); }}>{state.lanes.map((lane) => <option key={lane}>{lane}</option>)}</select></label>
          <label>New lane<input value={newLane} onChange={(event) => setNewLane(event.currentTarget.value)} required /></label>
          <fieldset><legend>Cards to move</legend>{sourceCards.length === 0 ? <p className="empty-copy">This lane has no active cards.</p> : sourceCards.map((card) => <label className="checkbox-label" key={card.id}><input type="checkbox" checked={selected.has(card.id)} onChange={() => setSelected((current) => { const next = new Set(current); if (next.has(card.id)) next.delete(card.id); else next.add(card.id); return next; })} />{card.title}</label>)}</fieldset>
          <button aria-disabled={busy || selected.size === 0 || !newLane.trim()}>Split lane</button>
        </form>
      </>}
    </section>
  );
}
