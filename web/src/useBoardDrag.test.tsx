import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Card, Status } from "./types";
import { useBoardDrag } from "./useBoardDrag";

const first: Card = {
  id: "first", title: "First", status: "ready", lane: "Work", rank: 1, version: 1,
  description: "", tags: [], attention: null, commentCount: 0,
};
const dragged: Card = { ...first, id: "dragged", title: "Dragged", rank: 3 };
const last: Card = { ...first, id: "last", title: "Last", rank: 5 };
const otherLane: Card = { ...first, id: "other", title: "Other", lane: "Elsewhere", rank: 2 };
const nextRank: Card = { ...otherLane, id: "next", title: "Next", rank: 6 };

function Pile({ cards, onReorder }: { cards: Card[]; onReorder: (card: Card, beforeCardId?: string) => void }) {
  const drag = useBoardDrag(cards, () => {}, onReorder);
  const visible = cards.filter((card) => card.lane === "Work");
  return <div {...drag.pileTarget("ready", "Work", visible)}>
    {visible.map((card) => <div key={card.id} draggable data-board-card={card.id}
      data-reorder-position={drag.insertionPosition(card.id)}
      onDragStart={(event) => drag.startDragging(event, card)} onDragEnd={drag.stopDragging}>{card.title}</div>)}
  </div>;
}

function MoveBoard({ cards, onMove }: { cards: Card[]; onMove: (card: Card, status: Status) => void }) {
  const drag = useBoardDrag(cards, onMove);
  return <>
    {cards.map((card) => <div key={card.id} draggable onDragStart={(event) => drag.startDragging(event, card)}>{card.title}</div>)}
    <h2 {...drag.statusTarget("in_progress")}>In progress</h2>
  </>;
}

function fireDragPosition(target: HTMLElement, type: "dragover" | "drop", dataTransfer: DataTransfer, clientY: number) {
  // The test DOM does not reliably initialize mouse coordinates on DragEvent.
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  fireEvent(target, event);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("keeps unchanged pile order and places an end drop before the next global rank", () => {
  const onReorder = vi.fn();
  const cards = [first, otherLane, dragged, last, nextRank];
  const view = render(<Pile cards={cards} onReorder={onReorder} />);
  const source = screen.getByText("Dragged");
  const firstTile = screen.getByText("First");
  const lastTile = screen.getByText("Last");
  vi.spyOn(firstTile, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 80));
  vi.spyOn(lastTile, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 160, 100, 80));

  const unchanged = new DataTransfer();
  fireEvent.dragStart(source, { dataTransfer: unchanged });
  fireDragPosition(firstTile, "dragover", unchanged, 60);
  expect(firstTile).not.toHaveAttribute("data-reorder-position");
  expect(lastTile).not.toHaveAttribute("data-reorder-position");
  fireDragPosition(firstTile, "drop", unchanged, 60);
  expect(onReorder).not.toHaveBeenCalled();

  const moving = new DataTransfer();
  fireEvent.dragStart(source, { dataTransfer: moving });
  fireDragPosition(lastTile, "dragover", moving, 220);
  expect(lastTile).toHaveAttribute("data-reorder-position", "after");
  const refreshed = cards.map((card) => card.id === dragged.id ? { ...card, version: 2 } : card);
  view.rerender(<Pile cards={refreshed} onReorder={onReorder} />);
  expect(lastTile).not.toHaveAttribute("data-reorder-position");
  fireDragPosition(lastTile, "dragover", moving, 220);
  expect(lastTile).toHaveAttribute("data-reorder-position", "after");
  fireDragPosition(lastTile, "drop", moving, 220);
  expect(onReorder).toHaveBeenCalledExactlyOnceWith(dragged, nextRank.id);
  expect(lastTile).not.toHaveAttribute("data-reorder-position");
});

it("keeps a valid status target across a snapshot and cancels when the source moves", () => {
  const onMove = vi.fn();
  const view = render(<MoveBoard cards={[dragged]} onMove={onMove} />);
  const source = screen.getByText("Dragged");
  const target = screen.getByRole("heading", { name: "In progress" });

  const valid = new DataTransfer();
  fireEvent.dragStart(source, { dataTransfer: valid });
  fireEvent.dragOver(target, { dataTransfer: valid });
  expect(target).toHaveAttribute("data-drop-target");
  const updated = { ...dragged, version: 2, description: "Updated while dragging" };
  view.rerender(<MoveBoard cards={[updated]} onMove={onMove} />);
  expect(target).toHaveAttribute("data-drop-target");
  fireEvent.drop(target, { dataTransfer: valid });
  expect(onMove).toHaveBeenCalledExactlyOnceWith(dragged, "in_progress");

  const stale = new DataTransfer();
  fireEvent.dragStart(source, { dataTransfer: stale });
  fireEvent.dragOver(target, { dataTransfer: stale });
  expect(target).toHaveAttribute("data-drop-target");
  view.rerender(<MoveBoard cards={[{ ...updated, status: "accepted" }]} onMove={onMove} />);
  expect(target).not.toHaveAttribute("data-drop-target");
  fireEvent.drop(target, { dataTransfer: stale });
  expect(onMove).toHaveBeenCalledTimes(1);
});
