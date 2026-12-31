import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

type Drop = { lane: string; edge: "before" | "after" };
type Drag = {
  lane: string;
  pointer: number;
  handle: HTMLElement;
  row: HTMLElement;
  scroll: HTMLElement;
  startY: number;
  startScroll: number;
  clientY: number;
  frame: number;
  time: number;
  started: boolean;
};

function laneRows(list: HTMLOListElement) {
  return Array.from(list.children) as HTMLLIElement[];
}

function animateRow(row: HTMLElement, from: number) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const delta = from - row.getBoundingClientRect().top;
  if (Math.abs(delta) < 1) return;
  row.animate([{ translate: `0 ${delta}px` }, { translate: "0 0" }], {
    duration: 180,
    easing: "ease-out",
    id: "lane-reorder",
  });
}

function clearLaneAnimation(row: HTMLElement) {
  row.getAnimations().find((animation) => animation.id === "lane-reorder")?.cancel();
}

export function useLaneReorder({ lanes, enabled, onMove, onCancel }: {
  lanes: string[];
  enabled: boolean;
  onMove: (lane: string, beforeLane: string | null, origin: HTMLElement) => Promise<boolean>;
  onCancel: (lane: string) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);
  const active = useRef<Drag | null>(null);
  const settling = useRef<Drag | null>(null);
  const move = useRef<{ order: string[]; tops: Map<string, number> } | null>(null);
  const [dragLane, setDragLane] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);

  function prepareMove(lane: string, beforeLane: string | null) {
    const list = listRef.current;
    if (!list) return;
    const order = lanes.filter((name) => name !== lane);
    order.splice(beforeLane === null ? order.length : order.indexOf(beforeLane), 0, lane);
    const listTop = list.getBoundingClientRect().top;
    move.current = {
      order,
      tops: new Map(laneRows(list).map((row) => [row.dataset.lane!, row.getBoundingClientRect().top - listTop])),
    };
  }

  useLayoutEffect(() => {
    const list = listRef.current;
    const previous = move.current;
    if (!list || !previous) return;
    move.current = null;
    if (settling.current) {
      settling.current.row.style.removeProperty("translate");
      settling.current = null;
      setDragLane(null);
    }
    if (lanes.length !== previous.order.length || lanes.some((lane, index) => lane !== previous.order[index])) return;

    const listTop = list.getBoundingClientRect().top;
    for (const row of laneRows(list)) {
      const top = previous.tops.get(row.dataset.lane!);
      clearLaneAnimation(row);
      if (top !== undefined) animateRow(row, top + listTop);
    }
  }, [lanes]);

  function placeMarker(drag: Drag): Drop | null {
    const list = listRef.current;
    if (!list) return null;
    const bounds = list.getBoundingClientRect();
    const y = Math.max(bounds.top, Math.min(drag.clientY, bounds.bottom)) - bounds.top - list.clientTop;
    const rows = laneRows(list).filter((row) => row !== drag.row);
    const next = rows.find((row) => y < row.offsetTop + row.offsetHeight / 2);
    const afterSource = (drag.row.nextElementSibling as HTMLElement | null)?.dataset.lane;
    if (next?.dataset.lane === afterSource) return null;
    if (next) return { lane: next.dataset.lane!, edge: "before" };
    const last = rows.at(-1);
    return last ? { lane: last.dataset.lane!, edge: "after" } : null;
  }

  function updateDrag(drag: Drag) {
    const list = listRef.current;
    if (!list) return null;
    const offset = drag.clientY - drag.startY + drag.scroll.scrollTop - drag.startScroll;
    const min = -drag.row.offsetTop;
    const max = list.clientHeight - drag.row.offsetHeight - drag.row.offsetTop;
    drag.row.style.translate = `0 ${Math.max(min, Math.min(offset, max))}px`;
    const marker = placeMarker(drag);
    setDrop((current) => current?.lane === marker?.lane && current?.edge === marker?.edge ? current : marker);
    return marker;
  }

  function autoscroll(drag: Drag, now: number) {
    if (active.current !== drag) return;
    const { top, bottom, height } = drag.scroll.getBoundingClientRect();
    const edge = Math.min(drag.row.offsetHeight, height / 3);
    const above = Math.max(0, top + edge - drag.clientY);
    const below = Math.max(0, drag.clientY - (bottom - edge));
    const elapsed = Math.min(now - drag.time, 32);
    const old = drag.scroll.scrollTop;
    if (edge > 0) {
      const speed = Math.max(-1, Math.min(1, (below - above) / edge)) * 0.9;
      drag.scroll.scrollTop += speed * elapsed;
    }
    if (drag.scroll.scrollTop !== old) updateDrag(drag);
    drag.time = now;
    drag.frame = requestAnimationFrame((time) => autoscroll(drag, time));
  }

  function stop(drag: Drag, dropped: boolean) {
    const marker = dropped && drag.started ? updateDrag(drag) : null;
    active.current = null;
    cancelAnimationFrame(drag.frame);
    if (drag.handle.hasPointerCapture(drag.pointer)) drag.handle.releasePointerCapture(drag.pointer);
    setDrop(null);

    if (marker) {
      const beforeLane = marker.edge === "before" ? marker.lane : null;
      prepareMove(drag.lane, beforeLane);
      settling.current = drag;
      void onMove(drag.lane, beforeLane, drag.handle).then((applied) => {
        if (applied || settling.current !== drag) return;
        const from = drag.row.getBoundingClientRect().top;
        move.current = null;
        settling.current = null;
        drag.row.style.removeProperty("translate");
        setDragLane(null);
        animateRow(drag.row, from);
      });
    } else {
      const from = drag.row.getBoundingClientRect().top;
      drag.row.style.removeProperty("translate");
      setDragLane(null);
      if (!drag.started) return;
      if (!dropped) {
        drag.row.scrollIntoView({ block: "nearest", inline: "nearest" });
        onCancel(drag.lane);
      }
      animateRow(drag.row, from);
    }
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      const drag = active.current;
      if (event.key !== "Escape" || !drag) return;
      event.preventDefault();
      event.stopPropagation();
      stop(drag, false);
    }
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  });

  useEffect(() => () => {
    if (active.current) cancelAnimationFrame(active.current.frame);
    settling.current = null;
  }, []);

  const handleProps = (lane: string) => ({
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!enabled || active.current || settling.current || event.button !== 0 || !event.isPrimary) return;
      const handle = event.currentTarget;
      const row = handle.closest<HTMLElement>("li[data-lane]");
      const scroll = listRef.current?.closest<HTMLElement>(".project-tools-body");
      if (!row || !scroll) return;
      handle.setPointerCapture(event.pointerId);
      active.current = {
        lane, pointer: event.pointerId, handle, row, scroll, startY: event.clientY, startScroll: scroll.scrollTop,
        clientY: event.clientY, frame: 0, time: 0, started: false,
      };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const drag = active.current;
      if (!drag || drag.pointer !== event.pointerId) return;
      drag.clientY = event.clientY;
      if (!drag.started) {
        if (Math.abs(drag.clientY - drag.startY) < 4) return;
        clearLaneAnimation(drag.row);
        drag.started = true;
        setDragLane(lane);
        drag.time = performance.now();
        drag.frame = requestAnimationFrame((time) => autoscroll(drag, time));
      }
      updateDrag(drag);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const drag = active.current;
      if (!drag || drag.pointer !== event.pointerId) return;
      drag.clientY = event.clientY;
      stop(drag, true);
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      const drag = active.current;
      if (drag?.pointer === event.pointerId) stop(drag, false);
    },
  });

  return { listRef, dragLane, drop, handleProps, prepareMove };
}
