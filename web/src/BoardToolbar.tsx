import { useEffect, useRef, type ReactNode, type RefCallback, type RefObject } from "react";
import { ArchiveIcon, ChevronIcon, ExportIcon, ImportIcon, LanesIcon, LinksIcon, PlusIcon, SearchIcon, SettingsIcon } from "./icons";
import { followWorkspaceLink } from "./routes";

interface BoardToolbarProps {
  projectName: string;
  cardCount: number;
  laneCount: number;
  search: { panelId: string; expanded: boolean; count: number; trigger?: RefObject<HTMLButtonElement | null>; onToggle: () => void; onClear?: () => void };
  matchingCount?: number;
  groupByLane?: boolean;
  onToggleGrouping?: () => void;
  laneViewControl?: RefCallback<HTMLElement>;
  focusedLane?: { name: string; allLanesHref: string; onShowAll: () => void };
  linesEnabled: boolean;
  onToggleLines: () => void;
  legend?: ReactNode;
  onOpenTools: (trigger: HTMLElement) => void;
  createTrigger: RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
  optionsTrigger: RefObject<HTMLElement | null>;
  onImport: (kind: "markdown" | "json") => void;
  onExport: () => void;
  exportBusy: boolean;
  archiveHref: string;
  onOpenArchive: () => void;
}

export function BoardToolbar({ projectName, cardCount, laneCount, search, matchingCount, groupByLane, onToggleGrouping, laneViewControl, focusedLane, linesEnabled, onToggleLines, legend,
  onOpenTools, createTrigger, onCreate, optionsTrigger, onImport, onExport, exportBusy, archiveHref,
  onOpenArchive }: BoardToolbarProps) {
  const options = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function dismissOutside(event: PointerEvent) {
      const disclosure = options.current;
      if (disclosure?.open && event.target instanceof Node && !disclosure.contains(event.target)) disclosure.open = false;
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, []);

  function closeOptions() {
    if (options.current) options.current.open = false;
    optionsTrigger.current?.focus();
  }

  function runOption(action: () => void) {
    closeOptions();
    action();
  }

  return (
    <header className="board-toolbar">
      <div>
        <div className="board-title-row">
          <h1>{projectName}</h1>
          {focusedLane && <a ref={laneViewControl} href={focusedLane.allLanesHref} className="button-link" onClick={(event) => followWorkspaceLink(event, focusedLane.onShowAll)}>All lanes</a>}
        </div>
        <div className="board-summary">
          <p>{focusedLane ? <>{focusedLane.name} · {cardCount} cards</> : <>{cardCount} cards · {laneCount || 1} lanes</>}</p>
          <p role="status" className={matchingCount === undefined ? "sr-only" : undefined}>
            {matchingCount === undefined ? "" : matchingCount === 0 ? "No matching cards" : `${matchingCount} of ${cardCount} cards match`}
          </p>
          {!search.expanded && search.count > 0 && <button type="button" className="board-summary-clear" onClick={search.onClear}>Clear filters</button>}
          {linesEnabled && legend}
        </div>
      </div>
      <div className="toolbar-actions">
        <button ref={search.trigger} type="button" className="action-with-icon board-search-toggle" aria-expanded={search.expanded} aria-controls={search.panelId}
          aria-description={search.count > 0 ? `${search.count} active filters` : undefined} onClick={search.onToggle}>
          <SearchIcon /> Search{search.count > 0 && <span className="board-search-count" aria-hidden="true">{search.count}</span>}
        </button>
        <button ref={createTrigger} type="button" className="primary-button action-with-icon" onClick={onCreate}><PlusIcon /> Add card</button>
        <details ref={options} className="board-options"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.preventDefault();
            event.stopPropagation();
            closeOptions();
          }}>
          <summary ref={(element) => {
            optionsTrigger.current = element;
            if (!focusedLane) laneViewControl?.(element);
          }} className="button-link action-with-icon">
            More <span className="options-chevron"><ChevronIcon /></span>
          </summary>
          <div className="board-option-actions">
            {!focusedLane && onToggleGrouping && <button type="button" className="action-with-icon" aria-pressed={groupByLane} onClick={onToggleGrouping}><LanesIcon /> Group by lane</button>}
            <button type="button" className="action-with-icon" aria-pressed={linesEnabled} onClick={onToggleLines}><LinksIcon /> Relationship lines</button>
            <button type="button" className="action-with-icon" onClick={() => {
              const trigger = optionsTrigger.current;
              if (trigger) runOption(() => onOpenTools(trigger));
            }}><SettingsIcon /> Project tools</button>
            <a href={archiveHref} className="button-link action-with-icon" onClick={(event) => followWorkspaceLink(event, () => runOption(onOpenArchive))}><ArchiveIcon /> Archive</a>
            <div className="board-option-transfer">
              <button type="button" className="action-with-icon" onClick={() => runOption(() => onImport("markdown"))}><ImportIcon /> Import Markdown</button>
              <button type="button" className="action-with-icon" onClick={() => runOption(() => onImport("json"))}><ImportIcon /> Import JSON</button>
              <button type="button" className="action-with-icon" disabled={exportBusy} onClick={() => runOption(onExport)}><ExportIcon /> {exportBusy ? "Exporting…" : "Export JSON"}</button>
            </div>
          </div>
        </details>
      </div>
    </header>
  );
}
