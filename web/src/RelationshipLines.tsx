import { useId, useLayoutEffect, useRef, useState } from "react";
import type { Card } from "./types";

const kinds = ["blocking", "advisory", "parent"] as const;
type Kind = typeof kinds[number];
interface Connection {
  from: string;
  to: string;
  kind: Kind;
}

const storageKey = "nagare.relationshipLines";

export function useRelationshipLines() {
  const [enabled, setEnabled] = useState(() => {
    try {
      return window.localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setEnabled(!enabled);
    try {
      window.localStorage.setItem(storageKey, String(!enabled));
    } catch {
      // Keep the choice for this board even when storage is disabled.
    }
  };
  return { enabled, toggle };
}

export function RelationshipLegend() {
  return (
    <div className="relationship-legend">
      <span data-kind="blocking">Blocking</span>
      <span data-kind="advisory">Advisory</span>
      <span data-kind="parent">Parent → subtask</span>
    </div>
  );
}

interface Position {
  left: number;
  right: number;
  middle: number;
  laneTop: number;
}

function route(source: Position, target: Position, kind: Kind) {
  // Use the gutters beside each pile and the strip above the lane's cards.
  const offset = (kinds.indexOf(kind) - 1) * 3;
  const sameColumn = source.left === target.left;
  const direction = source.left <= target.left ? 1 : -1;
  const start = direction === 1 ? source.right : source.left;
  const end = sameColumn || direction === -1 ? target.right : target.left;
  // Keep same-pile links apart from arrows to the neighboring column.
  const port = offset * 5 + (sameColumn ? 4 : -4);
  const y1 = source.middle + port;
  const y2 = target.middle + port;
  if (sameColumn) {
    const side = start + 15 + offset / 2;
    return `M${start} ${y1} H${side} V${y2} H${end}`;
  }
  const near = start + direction * 11 + offset;
  const far = end - direction * 11 + offset;
  const path = `M${start} ${y1} H${near}`;
  if (Math.abs(near - far) < 1) return `${path} V${y2} H${end}`;
  const across = Math.max(source.laneTop, target.laneTop) + 8 + offset;
  return `${path} V${across} H${far} V${y2} H${end}`;
}

function connections(cards: Card[]): Connection[] {
  const links: Connection[] = [];
  for (const card of cards) {
    if (card.parent && !card.parent.archived) {
      links.push({ from: card.parent.id, to: card.id, kind: "parent" });
    }
    for (const item of card.prerequisites ?? []) {
      if (!item.archived) links.push({ from: item.id, to: card.id, kind: item.blocking === false ? "advisory" : "blocking" });
    }
  }
  return links;
}

export function RelationshipLines({ cards, selectedId }: { cards: Card[]; selectedId?: string }) {
  const prefix = useId();
  const svg = useRef<SVGSVGElement>(null);
  const links = connections(cards);
  const highlighted = ({ from, to }: Connection) => from === selectedId || to === selectedId;
  const hasSelection = links.some(highlighted);

  // The SVG scrolls with the grid. Rebind after React changes the rendered
  // piles (including collapse and reorder), then track intrinsic size changes.
  useLayoutEffect(() => {
    const layer = svg.current!;
    const grid = layer.parentElement!;
    const tiles = grid.querySelectorAll<HTMLElement>("[data-board-card]");
    const paths = layer.querySelectorAll<SVGPathElement>("path[data-from]");
    const measure = () => {
      const origin = layer.getBoundingClientRect();
      const positions = new Map<string, Position>();
      for (const tile of tiles) {
        const rect = tile.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        positions.set(tile.dataset.boardCard!, {
          left: rect.left - origin.left,
          right: rect.right - origin.left,
          middle: rect.top - origin.top + rect.height / 2,
          laneTop: tile.parentElement!.getBoundingClientRect().top - origin.top,
        });
      }
      for (const path of paths) {
        const from = positions.get(path.dataset.from!);
        const to = positions.get(path.dataset.to!);
        if (from && to) path.setAttribute("d", route(from, to, path.dataset.kind as Kind));
        else path.removeAttribute("d");
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    for (const tile of tiles) observer.observe(tile);
    for (const header of grid.querySelectorAll(".swimlane-label, .swimlane-headings")) observer.observe(header);
    return () => observer.disconnect();
  });

  return (
    <svg ref={svg} className="relationship-lines" aria-hidden="true">
      <defs>
        {kinds.map((kind) => (
          <marker key={kind} id={`${prefix}-${kind}`} data-kind={kind} markerWidth="7" markerHeight="8"
            refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0 0 L7 4 L0 8 Z" fill="currentColor" />
          </marker>
        ))}
      </defs>
      {links.sort((a, b) => Number(highlighted(a)) - Number(highlighted(b))).map((link) => (
        <path key={`${link.kind}-${link.from}-${link.to}`} data-kind={link.kind} data-from={link.from} data-to={link.to}
          opacity={hasSelection && !highlighted(link) ? 0.22 : 1}
          markerEnd={`url(#${prefix}-${link.kind})`} />
      ))}
    </svg>
  );
}
