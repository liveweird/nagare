import { Component, createRef, type ReactNode } from "react";
import type { Card } from "./types";

interface Props {
  cards: Card[];
  projectName: string;
  children: ReactNode;
}

interface Position {
  rect: DOMRect;
  visible: boolean;
}

interface Snapshot {
  moved: Set<string>;
  positions: Map<string, Position>;
  scrollLeft: number;
  scrollTop: number;
  focus?: { pile: HTMLElement; cardId?: string };
}

function movedCards(previous: Card[], current: Card[]) {
  const statuses = new Map(previous.map((card) => [card.id, card.status]));
  return new Set(current.filter((card) => statuses.has(card.id) && statuses.get(card.id) !== card.status).map((card) => card.id));
}

function cardElements(board: HTMLElement, ids: Set<string>) {
  const elements = new Map<string, HTMLElement>();
  for (const tile of board.querySelectorAll<HTMLElement>("[data-board-card]")) {
    const id = tile.dataset.boardCard!;
    if (!ids.has(id)) continue;
    const card = tile.querySelector<HTMLElement>("[data-board-card-motion]");
    if (card) elements.set(id, card);
  }
  return elements;
}

function intersects(rect: DOMRect, viewport: DOMRect) {
  return rect.width > 0 && rect.height > 0 && rect.left < viewport.right && rect.right > viewport.left &&
    rect.top < viewport.bottom && rect.bottom > viewport.top;
}

export class BoardCardMotion extends Component<Props> {
  private readonly board = createRef<HTMLDivElement>();
  private readonly animations = new Map<HTMLElement, Animation>();
  private preference?: MediaQueryList;

  componentDidMount() {
    this.preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.preference.addEventListener("change", this.onMotionPreferenceChanged);
  }

  componentWillUnmount() {
    this.preference?.removeEventListener("change", this.onMotionPreferenceChanged);
    this.stopAnimations();
  }

  // Measure before React replaces a card's tile in the destination column.
  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const board = this.board.current;
    if (!board || previous.cards === this.props.cards) return null;
    const moved = movedCards(previous.cards, this.props.cards);

    const active = board.ownerDocument.activeElement;
    const pile = active?.matches(".card-link, .pile-toggle") ? active.closest<HTMLElement>(".swimlane-cell") : null;
    const focus = pile && board.contains(pile) ? { pile, cardId: active?.closest<HTMLElement>("[data-board-card]")?.dataset.boardCard } : undefined;
    if (!moved.size && !focus) return null;

    const positions = new Map<string, Position>();
    if (moved.size && !this.preference?.matches) {
      const viewport = board.getBoundingClientRect();
      for (const [id, card] of cardElements(board, moved)) {
        const rect = card.getBoundingClientRect();
        if (rect.width && rect.height) positions.set(id, { rect, visible: intersects(rect, viewport) });
      }
    }

    return { moved, positions, scrollLeft: board.scrollLeft, scrollTop: board.scrollTop, focus };
  }

  componentDidUpdate(_previous: Props, _state: unknown, snapshot: Snapshot | null) {
    this.stopAnimations((card) => !card.isConnected);
    const board = this.board.current;
    if (!board || !snapshot) return;

    if (board.scrollLeft !== snapshot.scrollLeft) board.scrollLeft = snapshot.scrollLeft;
    if (board.scrollTop !== snapshot.scrollTop) board.scrollTop = snapshot.scrollTop;
    const { focus } = snapshot;
    const visibleIds = new Set(snapshot.moved);
    if (focus?.cardId !== undefined) visibleIds.add(focus.cardId);
    const cards = cardElements(board, visibleIds);

    const document = board.ownerDocument;
    if (focus && document.activeElement === document.body) {
      const link = focus.cardId === undefined ? undefined : cards.get(focus.cardId)?.querySelector<HTMLElement>(".card-link");
      link?.focus({ preventScroll: true });
      if (document.activeElement === document.body && board.contains(focus.pile)) {
        const fallback = focus.pile.querySelector<HTMLElement>(".pile-toggle") ?? focus.pile.querySelector<HTMLElement>(".card-link");
        fallback?.focus({ preventScroll: true });
      }
      if (document.activeElement === document.body) board.focus({ preventScroll: true });
    }

    if (!snapshot.positions.size || this.preference?.matches) return;
    const viewport = board.getBoundingClientRect();
    const moves = [];
    for (const [id, before] of snapshot.positions) {
      const card = cards.get(id);
      if (!card || typeof card.animate !== "function") continue;
      const after = card.getBoundingClientRect();
      if (!after.width || !after.height || (!before.visible && !intersects(after, viewport))) continue;
      const x = before.rect.left - after.left;
      const y = before.rect.top - after.top;
      if (x || y) moves.push({ card, x, y });
    }
    for (const { card, x, y } of moves) {
      const animation = card.animate([
        { transform: `translate(${x}px, ${y}px)`, zIndex: 3 },
        { transform: "translate(0, 0)", zIndex: 3 },
      ], { duration: 250, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)" });
      this.animations.set(card, animation);
      animation.onfinish = () => this.animations.delete(card);
    }
  }

  private onMotionPreferenceChanged = (event: MediaQueryListEvent) => {
    if (event.matches) this.stopAnimations();
  };

  private stopAnimations(shouldStop = (_card: HTMLElement) => true) {
    for (const [card, animation] of this.animations) {
      if (!shouldStop(card)) continue;
      animation.cancel();
      this.animations.delete(card);
    }
  }

  render() {
    return <div ref={this.board} className="board-scroll" role="region" aria-label={`${this.props.projectName} Kanban board`} tabIndex={0}>
      {this.props.children}
    </div>;
  }
}
