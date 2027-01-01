import { useLayoutEffect, useRef, useState, type DragEvent } from "react";
import type { Card, Status } from "./types";

const CARD_DRAG_TYPE = "application/x-nagare-card";

type InsertionPosition = "before" | "after";
type DropIntent =
  | { kind: "move"; status: Status }
  | { kind: "reorder"; anchorId: string; position: InsertionPosition; beforeCardId?: string };

type Hover =
  | { element: HTMLElement; status: Status }
  | { element: HTMLElement; anchorId: string; position: InsertionPosition };

function findInsertion(event: DragEvent<HTMLElement>, source: Card, visibleCards: Card[]) {
  const tiles = event.currentTarget.querySelectorAll<HTMLElement>("[data-board-card]");
  const peers = visibleCards.filter((card) => card.id !== source.id);
  const peerIndices = new Map(peers.map((card, index) => [card.id, index]));
  let last: { anchor: Card; index: number } | undefined;

  for (const tile of tiles) {
    const id = tile.dataset.boardCard;
    const index = id === undefined ? undefined : peerIndices.get(id);
    if (index === undefined) continue;
    const { top, bottom, height } = tile.getBoundingClientRect();
    if (!height) continue;
    const anchor = peers[index];
    if (event.clientY < top + height / 2) return { anchor, index, position: "before" as const };
    if (event.clientY <= bottom) return { anchor, index: index + 1, position: "after" as const };
    last = { anchor, index };
  }

  return last && { anchor: last.anchor, index: last.index + 1, position: "after" as const };
}

function followingCard(cards: Card[], anchor: Card, source: Card) {
  // Rank belongs to the whole status, even when the board only shows one lane.
  let next: Card | undefined;
  for (const card of cards) {
    if (card.status !== anchor.status || card.id === source.id || card.rank <= anchor.rank) continue;
    if (!next || card.rank < next.rank) next = card;
  }
  return next?.id;
}

function stillAtSource(cards: Card[], source: Card) {
  return cards.some((card) => card.id === source.id && card.status === source.status && card.lane === source.lane);
}

export function useBoardDrag(
  cards: Card[],
  onMoveCard: (card: Card, status: Status) => void,
  onReorderCard?: (card: Card, beforeCardId?: string) => void,
) {
  const dragged = useRef<Card | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);

  useLayoutEffect(() => {
    const source = dragged.current;
    if (!source) return;
    if (!stillAtSource(cards, source)) {
      dragged.current = null;
      setHover(null);
      return;
    }
    // A snapshot can change rank placement even when the status move remains valid.
    setHover((previous) => previous && "status" in previous && previous.element.isConnected ? previous : null);
  }, [cards]);

  function stopDragging() {
    dragged.current = null;
    setHover(null);
  }

  function startDragging(event: DragEvent<HTMLElement>, card: Card) {
    dragged.current = card;
    setHover(null);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(CARD_DRAG_TYPE, card.id);
  }

  function dropTarget(status: Status, lane?: string, visibleCards?: Card[]) {
    function intent(event: DragEvent<HTMLElement>, source: Card): DropIntent | null {
      if (!event.dataTransfer.types.includes(CARD_DRAG_TYPE)) return null;
      if (!stillAtSource(cards, source)) return null;
      if (source.status !== status) return { kind: "move", status };
      if (!onReorderCard || !visibleCards || (lane !== undefined && lane !== source.lane)) return null;
      const sourceIndex = visibleCards.findIndex((card) => card.id === source.id);
      if (sourceIndex === -1) return null;
      if (event.target instanceof Element && event.target.closest("[data-board-card]")?.getAttribute("data-board-card") === source.id) {
        return null;
      }

      const insertion = findInsertion(event, source, visibleCards);
      if (!insertion || insertion.index === sourceIndex) return null;
      const { anchor, position } = insertion;
      return {
        kind: "reorder", anchorId: anchor.id, position,
        beforeCardId: position === "before" ? anchor.id : followingCard(cards, anchor, source),
      };
    }

    return {
      "data-drop-target": hover !== null && "status" in hover && hover.status === status || undefined,
      onDragOver(event: DragEvent<HTMLElement>) {
        const source = dragged.current;
        if (!source) return;
        const target = intent(event, source);
        if (!target) {
          setHover(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const element = event.currentTarget;
        setHover((previous) => {
          if (target.kind === "move") {
            return previous?.element === element && "status" in previous ? previous : { element, status };
          }
          const { anchorId, position } = target;
          return previous?.element === element && "anchorId" in previous &&
            previous.anchorId === anchorId && previous.position === position ? previous : { element, anchorId, position };
        });
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        const element = event.currentTarget;
        setHover((previous) => previous?.element === element ? null : previous);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        const source = dragged.current;
        if (!source || event.dataTransfer.getData(CARD_DRAG_TYPE) !== source.id) return;
        const target = intent(event, source);
        stopDragging();
        if (!target) return;
        event.preventDefault();
        if (target.kind === "move") onMoveCard(source, target.status);
        else onReorderCard?.(source, target.beforeCardId);
      },
    };
  }

  return {
    startDragging,
    stopDragging,
    statusTarget: (status: Status) => dropTarget(status),
    pileTarget: (status: Status, lane: string | undefined, visibleCards: Card[]) => dropTarget(status, lane, visibleCards),
    insertionPosition: (cardId: string) => hover && "anchorId" in hover && hover.anchorId === cardId ? hover.position : undefined,
  };
}
