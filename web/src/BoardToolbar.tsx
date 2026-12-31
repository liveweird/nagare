import { useEffect, useRef, type ReactNode, type RefCallback, type RefObject } from "react";
import { ArchiveIcon, ChevronIcon, ExportIcon, ImportIcon, LinksIcon, PlusIcon, SearchIcon, SettingsIcon } from "./icons";
import { followWorkspaceLink } from "./routes";

interface BoardToolbarProps {
  projectName: string;
  cardCount: number;
  laneCount: number;
  search: { panelId: string; expanded: boolean; count: number; trigger?: RefObject<HTMLButtonElement | null>; onToggle: () => void };
  matchingCount?: number;
  groupByLane?: boolean;
  onToggleGrouping?: () => void;
  laneViewControl?: RefCallback<HTMLAnchorElement | HTMLButtonElement>;
  focusedLane?: { name: string; allLanesHref: string; onShowAll: () => void };
  linesEnabled: boolean;
  onToggleLines: () => void;
  legend?: ReactNode;
  onOpenTools: (trigger: HTMLButtonElement) => void;
  createTrigger: RefObject<HTMLButtonElement | null>;
  onCreate: () => void;
  transferTrigger: RefObject<HTMLElement | null>;
  onImport: (kind: "markdown" | "json") => void;
  onExport: () => void;
  exportBusy: boolean;
  archiveHref: string;
  onOpenArchive: () => void;
}

export function BoardToolbar({ projectName, cardCount, laneCount, search, matchingCount, groupByLane, onToggleGrouping, laneViewControl, focusedLane, linesEnabled, onToggleLines, legend,
  onOpenTools, createTrigger, onCreate, transferTrigger, onImport, onExport, exportBusy, archiveHref,
  onOpenArchive }: BoardToolbarProps) {
  const transfer = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function dismissOutside(event: PointerEvent) {
      const disclosure = transfer.current;
      if (disclosure?.open && event.target instanceof Node && !disclosure.contains(event.target)) disclosure.open = false;
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, []);

  function closeTransfer() {
    if (transfer.current) transfer.current.open = false;
    transferTrigger.current?.focus();
  }

  function runTransfer(action: () => void) {
    closeTransfer();
    action();
  }

  return (
    <header className="board-toolbar">
      <div>
        <div className="board-title-row">
          <h1>{projectName}</h1>
          {focusedLane
            ? <a ref={laneViewControl} href={focusedLane.allLanesHref} className="button-link" onClick={(event) => followWorkspaceLink(event, focusedLane.onShowAll)}>All lanes</a>
            : onToggleGrouping && <button ref={laneViewControl} type="button" aria-pressed={groupByLane} onClick={onToggleGrouping}>Group by lane</button>}
          <button type="button" className="action-with-icon" onClick={(event) => onOpenTools(event.currentTarget)}><SettingsIcon /> Project tools</button>
          <button ref={search.trigger} type="button" className="action-with-icon board-search-toggle" aria-expanded={search.expanded} aria-controls={search.panelId}
            aria-description={search.count > 0 ? `${search.count} active filters` : undefined} onClick={search.onToggle}>
            <SearchIcon /> Search{search.count > 0 && <span className="board-search-count" aria-hidden="true">{search.count}</span>}
          </button>
          <button type="button" className="action-with-icon" aria-pressed={linesEnabled} onClick={onToggleLines}><LinksIcon /> Relationship lines</button>
        </div>
        <div className="board-summary">
          <p>{focusedLane ? <>{focusedLane.name} · {cardCount} cards</> : <>{cardCount} cards · {laneCount || 1} lanes</>}</p>
          <p role="status" className={matchingCount === undefined ? "sr-only" : undefined}>
            {matchingCount === undefined ? "" : matchingCount === 0 ? "No matching cards" : `${matchingCount} of ${cardCount} cards match`}
          </p>
          {linesEnabled && legend}
        </div>
      </div>
      <div className="toolbar-actions">
        <button ref={createTrigger} type="button" className="primary-button action-with-icon" onClick={onCreate}><PlusIcon /> Add card</button>
        <a href={archiveHref} className="button-link action-with-icon" onClick={(event) => followWorkspaceLink(event, onOpenArchive)}><ArchiveIcon /> Archive</a>
        <details ref={transfer} className="board-transfer"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.preventDefault();
            event.stopPropagation();
            closeTransfer();
          }}>
          <summary ref={transferTrigger} className="button-link action-with-icon">
            Import / export <span className="transfer-chevron"><ChevronIcon /></span>
          </summary>
          <div className="board-transfer-actions">
            <button type="button" className="action-with-icon" onClick={() => runTransfer(() => onImport("markdown"))}><ImportIcon /> Import Markdown</button>
            <button type="button" className="action-with-icon" onClick={() => runTransfer(() => onImport("json"))}><ImportIcon /> Import JSON</button>
            <button type="button" className="action-with-icon" disabled={exportBusy} onClick={() => runTransfer(onExport)}><ExportIcon /> {exportBusy ? "Exporting…" : "Export JSON"}</button>
          </div>
        </details>
      </div>
    </header>
  );
}
