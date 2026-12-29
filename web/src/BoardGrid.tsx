import { useId, useMemo, useState, type ReactNode } from "react";
import { ChevronIcon } from "./icons";
import { RelationshipLines } from "./RelationshipLines";
import { STATUSES, STATUS_LABEL, type Card, type Status } from "./types";
import "./board-grid.css";

const COLLAPSIBLE_STATUSES = new Set<Status>(["on_hold", "done"]);

function toggled<T>(set: Set<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

interface BoardGridProps {
  projectName: string;
  cards: Card[];
  lanes: string[];
  showLines: boolean;
  selectedId?: string;
  renderCard: (card: Card) => ReactNode;
}

export function BoardGrid({ projectName, cards, lanes, showLines, selectedId, renderCard }: BoardGridProps) {
  const [collapsedStatuses, setCollapsedStatuses] = useState(new Set(COLLAPSIBLE_STATUSES));
  const [collapsedLanes, setCollapsedLanes] = useState(new Set<string>());
  const [narrowStatus, setNarrowStatus] = useState<Status>("ready");
  const prefix = useId();
  const columns = useMemo(() => {
    const byStatus = new Map<Status, Map<string, Card[]>>();
    for (const card of cards) {
      let column = byStatus.get(card.status);
      if (!column) {
        column = new Map();
        byStatus.set(card.status, column);
      }
      const lane = column.get(card.lane);
      if (lane) lane.push(card);
      else column.set(card.lane, [card]);
    }
    for (const column of byStatus.values()) {
      for (const pile of column.values()) pile.sort((left, right) => left.rank - right.rank);
    }
    return byStatus;
  }, [cards]);

  const visibleLanes = lanes.length > 0 ? lanes : ["General"];
  const count = (status: Status) => Array.from(columns.get(status)?.values() ?? [])
    .reduce((total, pile) => total + pile.length, 0);
  const toggleStatus = (status: Status) => {
    if (status === narrowStatus && !collapsedStatuses.has(status)) setNarrowStatus("ready");
    setCollapsedStatuses((previous) => toggled(previous, status));
  };

  return (
    <div className="board-grid-frame">
      <div className="board-status-picker">
        <label htmlFor={`${prefix}-visible-status`}>Status</label>
        <select id={`${prefix}-visible-status`} value={narrowStatus} onChange={(event) => {
          const status = event.currentTarget.value as Status;
          setNarrowStatus(status);
          setCollapsedStatuses((previous) => {
            const next = new Set(previous);
            next.delete(status);
            return next;
          });
        }}>
          {STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABEL[status]} ({count(status)})</option>)}
        </select>
      </div>
      <div className="board-scroll" role="region" aria-label={`${projectName} Kanban board`} tabIndex={0}>
        <div
          className="swimlane-grid"
          data-lines={showLines || undefined}
          data-hold-collapsed={collapsedStatuses.has("on_hold") || undefined}
          data-done-collapsed={collapsedStatuses.has("done") || undefined}
        >
          <div className="swimlane-headings">
            {STATUSES.map((status) => {
              const collapsed = collapsedStatuses.has(status);
              return (
                <header className={`swimlane-status status-${status}`} key={status} data-narrow={narrowStatus === status || undefined} data-collapsed={collapsed || undefined}>
                  <h2 className={collapsed ? "sr-only" : undefined} id={`${prefix}-${status}`}>{STATUS_LABEL[status]}</h2>
                  {!collapsed && <span className="status-count">{count(status)}</span>}
                  {COLLAPSIBLE_STATUSES.has(status) && (
                    <button
                      className="status-toggle"
                      aria-label={`${collapsed ? "Expand" : "Collapse"} ${STATUS_LABEL[status]}`}
                      aria-expanded={!collapsed}
                      onClick={() => toggleStatus(status)}
                    >
                      {collapsed ? <><span>{status === "on_hold" ? "Hold" : "Done"}</span><strong>{count(status)}</strong></> : <ChevronIcon />}
                    </button>
                  )}
                </header>
              );
            })}
          </div>
          {visibleLanes.map((lane, index) => {
            const expanded = !collapsedLanes.has(lane);
            const laneCount = cards.filter((card) => card.lane === lane).length;
            const labelId = `${prefix}-lane-${index}`;
            return (
              <section className="swimlane" key={lane} aria-labelledby={labelId}>
                <header className="swimlane-label">
                  <h3 id={labelId}>
                    <button aria-expanded={expanded} onClick={() => setCollapsedLanes((previous) => toggled(previous, lane))}>
                      <ChevronIcon /><span>{lane}</span><span className="lane-count">{laneCount}</span>
                    </button>
                  </h3>
                </header>
                {expanded && <div className="swimlane-cells">
                  {STATUSES.map((status) => {
                    const pile = columns.get(status)?.get(lane) ?? [];
                    const collapsed = collapsedStatuses.has(status);
                    return (
                      <div className="swimlane-cell" key={status} data-narrow={narrowStatus === status || undefined} data-collapsed={collapsed || undefined}
                        role={pile.length > 0 ? "group" : undefined} aria-labelledby={pile.length > 0 ? `${labelId} ${prefix}-${status}` : undefined}>
                        {collapsed && pile.length > 0
                          ? <button className="collapsed-stack" aria-label={`Show ${pile.length} cards in ${STATUS_LABEL[status]}, ${lane}`} onClick={() => toggleStatus(status)}>{pile.length}</button>
                          : pile.map((card) => <div key={card.id} data-board-card={card.id}>{renderCard(card)}</div>)}
                      </div>
                    );
                  })}
                </div>}
              </section>
            );
          })}
          {showLines && <RelationshipLines cards={cards} selectedId={selectedId} />}
        </div>
      </div>
    </div>
  );
}
