import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, type NagareApi } from "./api";
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, GripIcon, MergeIcon, RefreshIcon, SplitIcon } from "./icons";
import type { Card, LanesState } from "./types";
import { useLaneReorder } from "./useLaneReorder";
import "./lane-tools.css";

type LaneEdit =
  | { kind: "merge"; lane: string; source: string | null }
  | { kind: "split"; lane: string; name: string; cards: Set<string> };

function cardCount(count: number) {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

function laneError(reason: unknown) {
  if (reason instanceof ApiError && reason.type === "urn:nagare:problem:stale-lanes") {
    return "The project changed. Reload lanes to keep working with the latest layout.";
  }
  return reason instanceof Error ? reason.message : "Something went wrong";
}

export function LanesPanel({ api, project, cards, onBoardChanged }: {
  api: NagareApi;
  project: string;
  cards: Card[];
  onBoardChanged: () => void;
}) {
  const [state, setState] = useState<LanesState | null>(null);
  const [edit, setEdit] = useState<LaneEdit | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const pending = useRef(true);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const splitName = useRef<HTMLInputElement>(null);
  const firstSplitChoice = useRef<HTMLInputElement>(null);
  const focusNext = useRef<(() => HTMLElement | null) | null>(null);
  const headingId = useId();
  const mergeHeadingId = useId();
  const mergeSummaryId = useId();
  const splitHeadingId = useId();

  const lanes = state?.lanes ?? [];
  const cardsByLane = new Map<string, Card[]>();
  for (const card of cards) {
    if (card.archivedAt) continue;
    const laneCards = cardsByLane.get(card.lane);
    if (laneCards) laneCards.push(card);
    else cardsByLane.set(card.lane, [card]);
  }

  useEffect(() => {
    let current = true;
    void api.lanes(project).then((layout) => {
      if (current) setState(layout);
    }).catch((reason) => {
      if (current) setError(laneError(reason));
    }).finally(() => {
      if (current) {
        pending.current = false;
        setBusy(false);
      }
    });
    return () => { current = false; };
  }, [api, project]);

  useLayoutEffect(() => {
    const target = focusNext.current?.();
    focusNext.current = null;
    if (target && document.activeElement !== target) target.focus();
  });

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError(null);
    setAnnouncement("");
    try {
      await action();
      return true;
    } catch (reason) {
      setError(laneError(reason));
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function reload() {
    void run(async () => {
      const layout = await api.lanes(project);
      if (edit && !layout.lanes.includes(edit.lane)) {
        const name = edit.lane;
        setEdit(null);
        setError(`${name} is no longer an active lane.`);
        focusNext.current = () => reloadButton.current;
      } else if (edit?.kind === "merge" && edit.source && !layout.lanes.includes(edit.source)) {
        setEdit({ ...edit, source: null });
        setError(`${edit.source} is no longer active. Choose another lane to merge.`);
      }
      setState(layout);
      onBoardChanged();
    });
  }

  function write(action: (revision: string) => Promise<LanesState>, done: (layout: LanesState) => void): Promise<boolean> {
    if (!state) return Promise.resolve(false);
    return run(async () => {
      const layout = await action(state.revision);
      done(layout);
      setState(layout);
      onBoardChanged();
    });
  }

  function move(lane: string, beforeLane: string | null, origin: HTMLElement): Promise<boolean> {
    return write(
      (expectedRevision) => api.reorderLane(project, { lane, beforeLane: beforeLane ?? undefined, expectedRevision }),
      (layout) => {
        const index = layout.lanes.indexOf(lane);
        if (document.activeElement === origin) {
          const direction = origin.dataset.laneMove;
          const opposite = direction === "up" && index === 0 ? "down"
            : direction === "down" && index === layout.lanes.length - 1 ? "up" : null;
          focusNext.current = () => opposite
            ? origin.parentElement?.querySelector<HTMLButtonElement>(`[data-lane-move="${opposite}"]`) ?? origin
            : origin;
        }
        setAnnouncement(`Moved ${lane} to position ${index + 1} of ${layout.lanes.length}.`);
      },
    );
  }

  const { listRef, dragLane, drop, handleProps, prepareMove } = useLaneReorder({
    lanes,
    enabled: !busy && !edit && lanes.length > 1,
    onMove: move,
    onCancel: (lane) => setAnnouncement(`Reordering ${lane} canceled.`),
  });

  function moveOne(lane: string, index: number, direction: -1 | 1, origin: HTMLButtonElement) {
    if (pending.current || dragLane || index + direction < 0 || index + direction >= lanes.length) return;
    const beforeLane = lanes[direction === -1 ? index - 1 : index + 2] ?? null;
    prepareMove(lane, beforeLane);
    void move(lane, beforeLane, origin);
  }

  function editButton(lane: string, kind: LaneEdit["kind"]) {
    const row = Array.from(listRef.current?.children ?? []).find((item) => (item as HTMLElement).dataset.lane === lane);
    return row?.querySelector<HTMLButtonElement>(`[data-lane-action="${kind}"]`) ?? reloadButton.current;
  }

  function start(action: LaneEdit) {
    if (pending.current || dragLane) return;
    focusNext.current = () => action.kind === "split"
      ? splitName.current
      : listRef.current?.querySelector<HTMLInputElement>("input[type=checkbox]") ?? null;
    setEdit(action);
    setError(null);
    setAnnouncement("");
  }

  function finish(action: LaneEdit, lane = action.lane) {
    focusNext.current = () => editButton(lane, action.kind);
    setEdit(null);
    setError(null);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || pending.current) return;
    if (edit.kind === "merge") {
      const { source, lane: target } = edit;
      if (!source || !lanes.includes(source)) {
        setError("Choose a lane to merge.");
        listRef.current?.querySelector<HTMLInputElement>("input[type=checkbox]")?.focus();
        return;
      }
      void write(
        (expectedRevision) => api.mergeLane(project, { source, target, expectedRevision }),
        () => {
          finish(edit);
          setAnnouncement(`Merged ${source} into ${target}.`);
        },
      );
      return;
    }

    const lane = edit.name.trim();
    const cardIds = (cardsByLane.get(edit.lane) ?? []).filter((card) => edit.cards.has(card.id)).map((card) => card.id);
    if (!lane || Array.from(lane).length > 80 || lanes.includes(lane)) {
      setError(lanes.includes(lane) ? "That lane already exists. Enter a different name." : "Enter a lane name of 1–80 characters.");
      splitName.current?.focus();
      return;
    }
    if (cardIds.length !== edit.cards.size) {
      setEdit({ ...edit, cards: new Set(cardIds) });
      setError("Some selected cards left this lane. Review the selection before splitting.");
      firstSplitChoice.current?.focus();
      return;
    }
    if (cardIds.length === 0) {
      setError("Choose at least one card to move.");
      firstSplitChoice.current?.focus();
      return;
    }
    void write(
      (expectedRevision) => api.splitLane(project, { source: edit.lane, lane, cardIds, expectedRevision }),
      (layout) => {
        finish(edit, layout.lanes.includes(edit.lane) ? edit.lane : lane);
        setAnnouncement(`Moved ${cardCount(cardIds.length)} to ${lane}.`);
      },
    );
  }

  const cancel = (action: LaneEdit) => (
    <button type="button" className="action-with-icon" aria-disabled={busy} onClick={() => { if (!pending.current) finish(action); }}>
      <CloseIcon />Cancel
    </button>
  );

  return (
    <section className="tools-panel lane-tools" aria-labelledby={headingId}>
      <div className="tools-heading lane-tools-heading">
        <h3 id={headingId}>Lanes</h3>
        <button ref={reloadButton} type="button" className="action-with-icon" aria-disabled={busy || !!dragLane} onClick={() => { if (!dragLane) reload(); }}>
          <RefreshIcon />Reload lanes
        </button>
      </div>
      <p className="sr-only" role="status">{announcement}</p>
      {!edit && error && <p className="form-error" role="alert">{error}</p>}
      {!state && !error && <p role="status">Loading lanes…</p>}
      {state && lanes.length === 0 && <p className="empty-copy">No active lanes. Lanes appear when you add cards to them.</p>}
      {lanes.length > 0 && <form className="lane-tools-form" data-action={edit?.kind} onSubmit={submit}>
        {edit?.kind === "merge" && <div className="lane-merge-intro">
          <h4 id={mergeHeadingId}>Merge into {edit.lane}</h4>
          <p>Choose one lane to move all its cards into this lane.</p>
        </div>}
        <ol className="lane-order-list" aria-label="Lane order" aria-describedby={edit?.kind === "merge" ? mergeHeadingId : undefined} role="list" ref={listRef}>
          {lanes.map((lane, index) => {
            const laneCards = cardsByLane.get(lane) ?? [];
            const isMergeTarget = edit?.kind === "merge" && edit.lane === lane;
            const split = edit?.kind === "split" && edit.lane === lane ? edit : null;
            const summary = <>
              <span className="lane-row-name">{lane}</span>
              <span className="lane-row-count" aria-hidden={edit?.kind === "merge" && !isMergeTarget ? true : undefined}>{cardCount(laneCards.length)}</span>
            </>;
            return (
              <li key={lane} data-lane={lane} data-dragged={dragLane === lane || undefined} data-drop={drop?.lane === lane ? drop.edge : undefined}
                data-selected={isMergeTarget || split || (edit?.kind === "merge" && edit.source === lane) ? true : undefined}>
                <div className="lane-row">
                  {!edit && lanes.length > 1 && <span className="lane-drag-handle" aria-hidden="true" {...handleProps(lane)}><GripIcon /></span>}
                  {edit?.kind === "merge" && !isMergeTarget
                    ? <label className="lane-merge-choice">
                      <input type="checkbox" checked={edit.source === lane} disabled={busy} onChange={(event) => {
                        setEdit({ ...edit, source: event.currentTarget.checked ? lane : null });
                        setError(null);
                      }} />
                      <span className="lane-row-lead">{summary}</span>
                    </label>
                    : <div className="lane-row-lead">{summary}</div>}
                  {isMergeTarget && <span className="lane-keep"><MergeIcon />Keep this lane</span>}
                  {!edit && <div className="lane-row-actions">
                    {lanes.length > 1 && <>
                      <button type="button" className="icon-button" aria-label={`Move ${lane} up`} title="Move up" data-lane-move="up"
                        aria-disabled={busy || !!dragLane || index === 0} onClick={(event) => moveOne(lane, index, -1, event.currentTarget)}><ArrowUpIcon /></button>
                      <button type="button" className="icon-button" aria-label={`Move ${lane} down`} title="Move down" data-lane-move="down"
                        aria-disabled={busy || !!dragLane || index === lanes.length - 1} onClick={(event) => moveOne(lane, index, 1, event.currentTarget)}><ArrowDownIcon /></button>
                      <button type="button" className="action-with-icon lane-context-action" aria-label={`Merge into ${lane}`} title={`Merge into ${lane}`} data-lane-action="merge"
                        aria-disabled={busy || !!dragLane} onClick={() => start({ kind: "merge", lane, source: null })}><MergeIcon /><span>Merge</span></button>
                    </>}
                    <button type="button" className="action-with-icon lane-context-action" aria-label={`Split ${lane}`} title={`Split ${lane}`} data-lane-action="split"
                      aria-disabled={busy || !!dragLane} onClick={() => start({ kind: "split", lane, name: "", cards: new Set() })}><SplitIcon /><span>Split</span></button>
                  </div>}
                </div>
                {split && <section className="lane-split" aria-labelledby={splitHeadingId}>
                  <h4 id={splitHeadingId}>Split {lane}</h4>
                  <label>New lane<input ref={splitName} value={split.name} readOnly={busy} required
                    onChange={(event) => { setEdit({ ...split, name: event.currentTarget.value }); setError(null); }} /></label>
                  <fieldset>
                    <legend>Cards to move</legend>
                    <div className="lane-card-choices">
                      {laneCards.length === 0 && <p className="empty-copy">This lane has no active cards.</p>}
                      {laneCards.map((card, cardIndex) => <label key={card.id} className="lane-card-choice">
                        <input type="checkbox" ref={cardIndex === 0 ? firstSplitChoice : undefined} checked={split.cards.has(card.id)} disabled={busy}
                          onChange={(event) => {
                            const next = new Set(split.cards);
                            if (event.currentTarget.checked) next.add(card.id);
                            else next.delete(card.id);
                            setEdit({ ...split, cards: next });
                            setError(null);
                          }} />
                        <span>{card.title}</span>
                      </label>)}
                    </div>
                  </fieldset>
                  {error && <p className="form-error" role="alert">{error}</p>}
                  <footer className="lane-form-actions">
                    {cancel(split)}
                    <button type="submit" className="primary-button action-with-icon" aria-disabled={busy}><SplitIcon />Split lane</button>
                  </footer>
                </section>}
              </li>
            );
          })}
        </ol>
        {edit?.kind === "merge" && <div className="lane-merge-confirm">
          {edit.source && <p id={mergeSummaryId}>Move all active cards from <strong>{edit.source}</strong> into <strong>{edit.lane}</strong>.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <footer className="lane-form-actions">
            {cancel(edit)}
            <button type="submit" className="primary-button action-with-icon" aria-disabled={busy}
              aria-describedby={edit.source ? mergeSummaryId : undefined}><MergeIcon />Confirm merge</button>
          </footer>
        </div>}
      </form>}
    </section>
  );
}
