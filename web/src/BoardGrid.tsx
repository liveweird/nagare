import { useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { BoardCardMotion } from "./BoardCardMotion";
import { useColumnColors } from "./columnColors";
import { ChevronIcon } from "./icons";
import { RelationshipLines } from "./RelationshipLines";
import { STATUSES, STATUS_LABEL, type Card, type Status } from "./types";
import "./board-grid.css";

const COLLAPSIBLE_STATUSES = new Set<Status>(["on_hold", "done"]);
const CARD_DRAG_TYPE = "application/x-nagare-card";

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
  lanes: string[];
  showLines: boolean;
  selectedId?: string;
  onMoveCard: (card: Card, status: Status) => void;
  renderCard: (card: Card) => ReactNode;
}

export function BoardGrid({ projectName, projectSlug, cards, lanes, showLines, selectedId, onMoveCard, renderCard }: BoardGridProps) {
  const [collapsedStatuses, setCollapsedStatuses] = useState(new Set(COLLAPSIBLE_STATUSES));
  const [collapsedLanes, setCollapsedLanes] = useState(new Set<string>());
  const [narrowStatus, setNarrowStatus] = useState<Status>("ready");
  const [previousSelection, setPreviousSelection] = useState<Pick<Card, "id" | "status" | "lane">>();
  const [dropStatus, setDropStatus] = useState<Status | null>(null);
  const draggedCard = useRef<Card | null>(null);
  const columnColors = useColumnColors(projectSlug);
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

  const selected = selectedId ? cards.find((card) => card.id === selectedId) : undefined;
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
    if (selected && (selectionChanged || laneChanged) && collapsedLanes.has(selected.lane)) {
      setCollapsedLanes(toggled(collapsedLanes, selected.lane));
    }
  }

  const visibleLanes = lanes.length > 0 ? lanes : ["General"];
  const count = (status: Status) => Array.from(columns.get(status)?.values() ?? [])
    .reduce((total, pile) => total + pile.length, 0);
  const toggleStatus = (status: Status) => {
    if (status === narrowStatus && !collapsedStatuses.has(status)) setNarrowStatus("ready");
    setCollapsedStatuses((previous) => toggled(previous, status));
  };

  const stopDragging = () => {
    draggedCard.current = null;
    setDropStatus(null);
  };
  const startDragging = (event: DragEvent, card: Card) => {
    draggedCard.current = card;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(CARD_DRAG_TYPE, card.id);
  };
  const dropTarget = (status: Status) => {
    const draggingHere = (event: DragEvent) => {
      const card = draggedCard.current;
      return card && card.status !== status && event.dataTransfer.types.includes(CARD_DRAG_TYPE) && cards.some((current) => current.id === card.id);
    };
    return {
      "data-drop-target": dropStatus === status || undefined,
      onDragOver: (event: DragEvent) => {
        if (!draggingHere(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropStatus(status);
      },
      onDragLeave: (event: DragEvent) => {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setDropStatus((current) => current === status ? null : current);
      },
      onDrop: (event: DragEvent) => {
        const card = draggedCard.current;
        if (!card || !draggingHere(event) || event.dataTransfer.getData(CARD_DRAG_TYPE) !== card.id) return;
        event.preventDefault();
        stopDragging();
        onMoveCard(card, status);
      },
    };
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
      <BoardCardMotion key={projectSlug} projectName={projectName} cards={cards}>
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
                <header className={`swimlane-status status-${status}`} key={status} data-column-color={columnColors[status]} data-narrow={narrowStatus === status || undefined} data-collapsed={collapsed || undefined} {...dropTarget(status)}>
                  <h2 className={collapsed ? "sr-only" : undefined} id={`${prefix}-${status}`}>{STATUS_LABEL[status]}</h2>
                  {!collapsed && <span className="status-count">{count(status)}</span>}
                  {COLLAPSIBLE_STATUSES.has(status) && (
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
                      <div className="swimlane-cell" key={status} data-column-color={columnColors[status]} data-narrow={narrowStatus === status || undefined} data-collapsed={collapsed || undefined} {...dropTarget(status)}
                        role={pile.length > 0 ? "group" : undefined} aria-labelledby={pile.length > 0 ? `${labelId} ${prefix}-${status}` : undefined}>
                        {collapsed && pile.length > 0
                          ? <button className="collapsed-stack" aria-label={`Show ${pile.length} cards in ${STATUS_LABEL[status]}, ${lane}`} onClick={() => toggleStatus(status)}>{pile.length}</button>
                          : pile.map((card) => <div key={card.id} data-board-card={card.id} draggable onDragStart={(event) => startDragging(event, card)} onDragEnd={stopDragging}>
                            <div data-board-card-motion>{renderCard(card)}</div>
                          </div>)}
                      </div>
                    );
                  })}
                </div>}
              </section>
            );
          })}
          {showLines && <RelationshipLines cards={cards} selectedId={selectedId} />}
        </div>
      </BoardCardMotion>
    </div>
  );
}
