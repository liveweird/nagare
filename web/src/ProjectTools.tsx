import { useEffect, useId, useRef, useState } from "react";
import type { NagareApi } from "./api";
import { COLUMN_COLORS, resetColumnColors, setColumnColor, useColumnColors } from "./columnColors";
import { LanesPanel } from "./LanesPanel";
import { STATUSES, STATUS_LABEL, type ActivityEvent, type Card, type Project, type ProjectOverview } from "./types";

const TOOL_TABS = { overview: "Overview", changes: "Changes", lanes: "Lanes", columns: "Column colors" } as const;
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
        {view === "overview" && <OverviewPanel api={api} project={project.slug} />}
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

function OverviewPanel({ api, project }: { api: NagareApi; project: string }) {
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
        <div>
          <strong>{activityKindLabel(event.kind)}{event.title ? ` · ${event.title}` : ""}</strong>
          <span>{event.actor}{event.agentTokenId ? ` · Token #${event.agentTokenId}` : ""} · <time dateTime={event.createdAt}>{timestamp(event.createdAt)}</time>{event.archived ? " · Archived" : ""}</span>
        </div>
        <p>{event.detail}</p>
        {event.cardId && <button type="button" onClick={() => onOpenCard(event.cardId!, event.archived)}>Open {event.archived ? "archived card" : "card"}</button>}
      </li>)}</ol>
      {nextBefore && <button type="button" aria-disabled={busy} onClick={() => void load(nextBefore)}>Older changes</button>}
    </section>
  );
}
