import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BoardCardMotion } from "./BoardCardMotion";
import { useColumnColors } from "./columnColors";
import { ChevronIcon } from "./icons";
import { RelationshipLines } from "./RelationshipLines";
import { followWorkspaceLink, laneHref } from "./routes";
import { STATUSES, STATUS_LABEL, type Card, type Status } from "./types";
import { useBoardDrag } from "./useBoardDrag";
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
  projectSlug: string;
  cards: Card[];
  matchingCards?: Card[];
  lanes: string[];
  groupByLane?: boolean;
  focusLane?: string;
  onOpenLane?: (lane: string) => void;
  showLines: boolean;
  selectedId?: string;
  onMoveCard: (card: Card, status: Status) => void;
  onReorderCard?: (card: Card, beforeCardId?: string) => void;
  renderCard: (card: Card) => ReactNode;
}

export function BoardGrid({ projectName, projectSlug, cards, matchingCards, lanes, groupByLane = true, focusLane, onOpenLane, showLines, selectedId, onMoveCard, onReorderCard, renderCard }: BoardGridProps) {
  const [collapsedStatuses, setCollapsedStatuses] = useState(new Set(COLLAPSIBLE_STATUSES));
  const [collapsedLanes, setCollapsedLanes] = useState(new Set<string>());
  const [collapsedPiles, setCollapsedPiles] = useState(new Set<string>());
  const [narrowStatus, setNarrowStatus] = useState<Status>();
  const [singleColumn, setSingleColumn] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const headings = useRef<HTMLDivElement>(null);
  const [previousSelection, setPreviousSelection] = useState<Pick<Card, "id" | "status" | "lane">>();
  const drag = useBoardDrag(cards, onMoveCard, onReorderCard);
  const columnColors = useColumnColors(projectSlug);
  const prefix = useId();
  useLayoutEffect(() => {
    const frameElement = frame.current;
    const pickerElement = picker.current;
    const headingElement = headings.current;
    const scrollport = headingElement?.closest<HTMLElement>(".board-scroll");
    if (!frameElement || !pickerElement || !headingElement || !scrollport) return;

    const measure = () => {
      // The container query that reveals the picker also switches the board to one column.
      setSingleColumn(pickerElement.offsetWidth > 0);
      scrollport.style.setProperty("--board-heading-height", `${headingElement.getBoundingClientRect().height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frameElement);
    observer.observe(headingElement);
    return () => observer.disconnect();
  }, [projectSlug]);

  const grouped = groupByLane || focusLane !== undefined;
  const filtered = matchingCards !== undefined;
  const displayCards = matchingCards ?? cards;
  const visibleCards = useMemo(() => focusLane === undefined ? displayCards : displayCards.filter((card) => card.lane === focusLane), [displayCards, focusLane]);
  const columns = useMemo(() => {
    const byStatus = new Map<Status, Map<string | null, Card[]>>();
    for (const card of visibleCards) {
      let column = byStatus.get(card.status);
      if (!column) {
        column = new Map();
        byStatus.set(card.status, column);
      }
      const row = grouped ? card.lane : null;
      const lane = column.get(row);
      if (lane) lane.push(card);
      else column.set(row, [card]);
    }
    for (const column of byStatus.values()) {
      for (const pile of column.values()) pile.sort((left, right) => left.rank - right.rank);
    }
    return byStatus;
  }, [grouped, visibleCards]);

  const laneStateKey = (lane: string) => JSON.stringify([focusLane, lane]);
  const pileStateKey = (lane: string, status: Status) => JSON.stringify([lane, status]);
  const selected = selectedId ? visibleCards.find((card) => card.id === selectedId) : undefined;
  const selectionChanged = selected?.id !== previousSelection?.id;
  const statusChanged = selected?.status !== previousSelection?.status;
  const laneChanged = selected?.lane !== previousSelection?.lane;
  if (selectionChanged || statusChanged || laneChanged) {
    // Reveal the destination in the same commit that moves the selected tile.
    setPreviousSelection(selected && { id: selected.id, status: selected.status, lane: selected.lane });
    if (selected && (selectionChanged || statusChanged)) {
      setNarrowStatus(selected.status);
      if (collapsedStatuses.has(selected.status)) setCollapsedStatuses(toggled(collapsedStatuses, selected.status));
    }
    if (selected && (selectionChanged || laneChanged)) {
      const laneKey = laneStateKey(selected.lane);
      if (collapsedLanes.has(laneKey)) setCollapsedLanes(toggled(collapsedLanes, laneKey));
    }
    if (grouped && selected && selectionChanged) {
      const pileKey = pileStateKey(selected.lane, selected.status);
      const firstCard = columns.get(selected.status)?.get(selected.lane)?.[0];
      if (firstCard?.id !== selected.id && collapsedPiles.has(pileKey)) {
        setCollapsedPiles(toggled(collapsedPiles, pileKey));
      }
    }
  }

  const matchingLanes = filtered ? new Set(visibleCards.map((card) => card.lane)) : null;
  const groupedLanes = focusLane !== undefined ? [focusLane]
    : matchingLanes ? lanes.filter((lane) => matchingLanes.has(lane))
    : lanes.length > 0 ? lanes : ["General"];
  const rows = grouped ? groupedLanes : [null];
  const preferredStatus = narrowStatus ?? "ready";
  const activeNarrowStatus = (narrowStatus === undefined || filtered) && !columns.has(preferredStatus)
    ? STATUSES.find((status) => columns.has(status)) ?? preferredStatus
    : preferredStatus;
  const canCollapseStatus = (status: Status) => COLLAPSIBLE_STATUSES.has(status) && (!filtered || !columns.has(status));
  const isStatusCollapsed = (status: Status) => canCollapseStatus(status) && collapsedStatuses.has(status)
    && !(singleColumn && activeNarrowStatus === status);
  const count = (status: Status) => Array.from(columns.get(status)?.values() ?? [])
    .reduce((total, pile) => total + pile.length, 0);
  const toggleStatus = (status: Status) => {
    if (status === narrowStatus && !collapsedStatuses.has(status)) setNarrowStatus(undefined);
    setCollapsedStatuses((previous) => toggled(previous, status));
  };

  return (
    <div className="board-grid-frame" ref={frame}>
      <div className="board-status-picker" ref={picker}>
        <label htmlFor={`${prefix}-visible-status`}>Status</label>
        <select id={`${prefix}-visible-status`} value={activeNarrowStatus} onChange={(event) => {
          const status = event.currentTarget.value as Status;
          setNarrowStatus(status);
          setCollapsedStatuses((previous) => {
            const next = new Set(previous);
            next.delete(status);
            return next;
          });
        }}>
          {STATUSES.map((status) => <option key={status} value={status} disabled={filtered && columns.size > 0 && !columns.has(status)}>{STATUS_LABEL[status]} ({count(status)})</option>)}
        </select>
      </div>
      <BoardCardMotion key={projectSlug} projectName={projectName} cards={visibleCards}>
        <div
          className="swimlane-grid"
          data-lines={showLines || undefined}
          data-hold-collapsed={isStatusCollapsed("on_hold") || undefined}
          data-done-collapsed={isStatusCollapsed("done") || undefined}
          onFocus={(event) => {
            const target = event.target;
            const header = headings.current;
            const scrollport = header?.closest<HTMLElement>(".board-scroll");
            if (!header || !scrollport || header.contains(target) || !target.matches(":focus-visible")) return;
            requestAnimationFrame(() => {
              if (target.ownerDocument.activeElement !== target) return;
              // Some engines skip native focus scrolling when a sticky header covers the target.
              const sticky = header.getBoundingClientRect();
              const focused = target.getBoundingClientRect();
              const overlap = sticky.bottom + 4 - focused.top;
              if (focused.bottom > sticky.top && overlap > 0) scrollport.scrollTop -= overlap;
            });
          }}
        >
          <div className="swimlane-headings" ref={headings}>
            {STATUSES.map((status) => {
              const collapsed = isStatusCollapsed(status);
              return (
                <header className={`swimlane-status status-${status}`} key={status} data-column-color={columnColors[status]} data-narrow={activeNarrowStatus === status || undefined} data-collapsed={collapsed || undefined} {...drag.statusTarget(status)}>
                  <h2 className={collapsed ? "sr-only" : undefined} id={`${prefix}-${status}`}>{STATUS_LABEL[status]}</h2>
                  {!collapsed && <span className="status-count">{count(status)}</span>}
                  {canCollapseStatus(status) && (
                    <button
                      className="status-toggle"
                      aria-label={`${collapsed ? "Expand" : "Collapse"} ${STATUS_LABEL[status]}`}
                      aria-expanded={!collapsed}
                      onClick={() => toggleStatus(status)}
                    >
                      {collapsed ? <><span className="status-toggle-label">{STATUS_LABEL[status]}</span><strong>{count(status)}</strong></> : <ChevronIcon />}
                    </button>
                  )}
                </header>
              );
            })}
          </div>
          {!columns.has(activeNarrowStatus) && <p className="board-empty-status">
            {filtered ? "No cards match the current filters." : `No cards in ${STATUS_LABEL[activeNarrowStatus]}.`}
          </p>}
          {rows.map((lane, index) => {
            const laneKey = lane === null ? undefined : laneStateKey(lane);
            const expanded = filtered || laneKey === undefined || !collapsedLanes.has(laneKey);
            const narrowLaneCount = columns.get(activeNarrowStatus)?.get(lane)?.length ?? 0;
            const laneCount = singleColumn ? narrowLaneCount : visibleCards.filter((card) => card.lane === lane).length;
            const labelId = lane === null ? undefined : `${prefix}-lane-${index}`;
            return (
              <section className="swimlane" key={lane === null ? "ungrouped" : `lane:${lane}`} aria-labelledby={labelId}
                data-empty-in-status={narrowLaneCount === 0 || undefined}>
                {lane !== null && laneKey !== undefined && <header className="swimlane-label">
                  <div className="swimlane-heading">
                    {!filtered && <button type="button" aria-labelledby={labelId} aria-expanded={expanded}
                      onClick={() => setCollapsedLanes((previous) => toggled(previous, laneKey))}>
                      <ChevronIcon />
                    </button>}
                    <h3 id={labelId}>{onOpenLane && focusLane === undefined
                      ? <a href={laneHref(projectSlug, lane)} onClick={(event) => followWorkspaceLink(event, () => onOpenLane(lane))}>{lane}</a>
                      : lane}</h3>
                    <span className="lane-count">{laneCount}</span>
                  </div>
                </header>}
                {expanded && <div className="swimlane-cells">
                  {STATUSES.map((status) => {
                    const pile = columns.get(status)?.get(lane) ?? [];
                    const collapsed = isStatusCollapsed(status);
                    const pileKey = !filtered && lane !== null && pile.length > 1 ? pileStateKey(lane, status) : undefined;
                    const pileCollapsed = pileKey !== undefined && collapsedPiles.has(pileKey);
                    const renderedCards = collapsed ? [] : pileCollapsed ? pile.slice(0, 1) : pile;
                    const statusId = `${prefix}-${status}`;
                    const hiddenCount = pile.length - 1;
                    const pileToggle = pileKey !== undefined && <button key="pile-toggle" type="button" className="pile-toggle" aria-expanded={!pileCollapsed}
                      aria-label={pileCollapsed
                        ? `Show ${hiddenCount} more ${hiddenCount === 1 ? "card" : "cards"} in ${STATUS_LABEL[status]}, ${lane}`
                        : `Collapse ${STATUS_LABEL[status]} cards in ${lane}`}
                      onClick={(event) => {
                        event.currentTarget.focus({ preventScroll: true });
                        setCollapsedPiles((previous) => toggled(previous, pileKey));
                      }}>
                      {pileCollapsed ? <><span aria-hidden="true">…</span> {hiddenCount} more</> : "Collapse"}
                    </button>;
                    return (
                      <div className="swimlane-cell" key={status} data-column-color={columnColors[status]} data-narrow={activeNarrowStatus === status || undefined} data-collapsed={collapsed || undefined}
                        {...drag.pileTarget(status, lane ?? undefined, renderedCards)}
                        role={pile.length > 0 ? "group" : undefined}
                        aria-labelledby={pile.length > 0 ? (labelId ? `${labelId} ${statusId}` : statusId) : undefined}>
                        {collapsed ? pile.length > 0 && (
                          <button type="button" className="collapsed-stack" aria-label={`Show ${pile.length} cards in ${STATUS_LABEL[status]}${lane === null ? "" : `, ${lane}`}`} onClick={() => toggleStatus(status)}>{pile.length}</button>
                        ) : renderedCards.flatMap((card, index) => {
                          const tile = <div key={card.id} data-board-card={card.id} data-reorder-position={drag.insertionPosition(card.id)} draggable
                            onDragStart={(event) => drag.startDragging(event, card)} onDragEnd={drag.stopDragging}>
                            <div data-board-card-motion>{renderCard(card)}</div>
                          </div>;
                          return index === 0 && pileToggle ? [tile, pileToggle] : [tile];
                        })}
                      </div>
                    );
                  })}
                </div>}
              </section>
            );
          })}
          {showLines && <RelationshipLines cards={visibleCards} selectedId={selectedId} />}
        </div>
      </BoardCardMotion>
    </div>
  );
}
