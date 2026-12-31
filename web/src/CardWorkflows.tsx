import { useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ApiError, type NagareApi } from "./api";
import { ArchiveIcon, MergeIcon, SplitIcon } from "./icons";
import type { Board, Card } from "./types";
import "./card-workflows.css";

interface ChildDraft { title: string; lane: string; description: string; tags: string }

const emptyChild: ChildDraft = { title: "", lane: "", description: "", tags: "" };
const workflowLabels = { merge: "Merge cards", split: "Split into cards", archive: "Archive card" };
type Workflow = keyof typeof workflowLabels;

function parseTags(value: string): string[] | null {
  const tags = value.split(/\r\n?|\n/).map((tag) => tag.trim()).filter(Boolean);
  return tags.length <= 10 && tags.every((tag) => Array.from(tag).length <= 40) && new Set(tags).size === tags.length ? tags : null;
}

export function CardWorkflows({ api, project, card, board, onUpdated, onBoardChanged, onError, onArchive, ownerBusy = false, archiveDisabledReason }: {
  api: NagareApi; project: string; card: Card; board: Board;
  onUpdated: (card: Card) => void; onBoardChanged: () => void; onError: (error: unknown) => void;
  onArchive?: (expectedVersion: number) => Promise<boolean>;
  ownerBusy?: boolean;
  archiveDisabledReason?: string;
}) {
  const [mode, setMode] = useState<Workflow | null>(null);
  const [mergeSource, setMergeSource] = useState("");
  const [mergeDescription, setMergeDescription] = useState("");
  const [mergeTags, setMergeTags] = useState("");
  const [remainingDescription, setRemainingDescription] = useState("");
  const [children, setChildren] = useState<ChildDraft[]>([emptyChild]);
  const [baseVersion, setBaseVersion] = useState(card.version);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const archiveDescriptionId = useId();

  const archiveBlock = card.attention ? "Resolve the open attention request before archiving." : archiveDisabledReason;
  const sourceCard = board.cards.find((candidate) => candidate.id === mergeSource && !candidate.archivedAt);
  const needsLatestVersion = conflict || card.version !== baseVersion;
  const actionsBlocked = ownerBusy || busy || needsLatestVersion;

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!mode || !element || element.open) return;
    element.showModal();
    if (mode === "archive") cancel.current?.focus();
  }, [mode]);

  const begin = (event: MouseEvent<HTMLButtonElement>, next: Workflow) => {
    if (ownerBusy || pending.current || (next === "archive" && archiveBlock)) return;
    // Safari can leave a clicked button unfocused. Establish the invoker before showModal.
    event.currentTarget.focus({ preventScroll: true });
    setMode(next);
    setBaseVersion(card.version);
    setConflict(false);
    setError(null);
  };

  const dismiss = () => {
    dialog.current?.close();
    setMode(null);
  };

  const updateChild = (index: number, field: keyof ChildDraft, value: string) => {
    setChildren((current) => current.map((child, childIndex) => childIndex === index ? { ...child, [field]: value } : child));
  };

  const write = async (action: () => Promise<void>) => {
    if (actionsBlocked || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      if (reason instanceof ApiError && reason.type === "urn:nagare:problem:stale-card") {
        setConflict(true);
        onBoardChanged();
      } else {
        setError(reason instanceof Error ? reason.message : "The action could not be completed.");
        if (!(reason instanceof ApiError) || reason.status >= 500) onError(reason);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const merge = async () => {
    if (!sourceCard || sourceCard.attention) return;
    const tags = mergeTags.trim() ? parseTags(mergeTags) : undefined;
    if (mergeTags.trim() && !tags) { setError("Use up to 10 unique tags, one per line and at most 40 characters each."); return; }
    await write(async () => {
      const result = await api.mergeCard(project, card.id, {
        expectedVersion: baseVersion, sourceCardId: sourceCard.id, sourceExpectedVersion: sourceCard.version,
        ...(mergeDescription.trim() ? { description: mergeDescription.trim() } : {}), ...(tags ? { tags } : {}),
      });
      onUpdated(result.card);
      onBoardChanged();
      dismiss();
      setMergeSource("");
      setMergeDescription("");
      setMergeTags("");
    });
  };

  const split = async () => {
    if (children.length < 1 || children.length > 9) return;
    const parsed = children.map((child) => ({ child, tags: child.tags.trim() ? parseTags(child.tags) : undefined }));
    if (parsed.some(({ child, tags }) => child.tags.trim() && !tags)) { setError("Use up to 10 unique tags per child, one per line and at most 40 characters each."); return; }
    if (children.some((child) => !child.title.trim())) { setError("Every new child needs a title."); return; }
    await write(async () => {
      const result = await api.splitCard(project, card.id, {
        expectedVersion: baseVersion,
        ...(remainingDescription.trim() ? { remainingDescription: remainingDescription.trim() } : {}),
        cards: parsed.map(({ child, tags }) => ({ title: child.title.trim(), ...(child.lane.trim() ? { lane: child.lane.trim() } : {}), ...(child.description.trim() ? { description: child.description.trim() } : {}), ...(tags ? { tags } : {}) })),
      });
      onUpdated(result.card);
      onBoardChanged();
      dismiss();
      setRemainingDescription("");
      setChildren([emptyChild]);
    });
  };

  const archive = async () => {
    if (!onArchive || archiveBlock) return;
    await write(async () => {
      if (await onArchive(baseVersion)) dismiss();
      else setError("The card was not archived. Please try again.");
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (commitDisabled) return;
    if (mode === "merge") void merge();
    if (mode === "split") void split();
    if (mode === "archive") void archive();
  };

  const commitDisabled = actionsBlocked || (mode === "merge" && (!sourceCard || !!sourceCard.attention))
    || (mode === "archive" && !!archiveBlock);
  const commitLabel = mode === "merge" ? (busy ? "Merging…" : "Merge cards")
    : mode === "split" ? (busy ? "Splitting…" : `Split into ${children.length} ${children.length === 1 ? "card" : "cards"}`)
    : (busy ? "Archiving…" : "Confirm archive");

  return (
    <div className="card-workflow-actions" role="group" aria-label="Card workflows">
      <button type="button" className="card-workflow-icon" aria-label="Merge another card" title="Merge another card" aria-haspopup="dialog"
        aria-disabled={ownerBusy || busy} onClick={(event) => begin(event, "merge")}><MergeIcon /></button>
      <button type="button" className="card-workflow-icon" aria-label="Split into cards" title="Split into cards" aria-haspopup="dialog"
        aria-disabled={ownerBusy || busy} onClick={(event) => begin(event, "split")}><SplitIcon /></button>
      {onArchive && <button type="button" className="card-workflow-icon" aria-label="Archive card" title={archiveBlock ?? "Archive card"}
        aria-description={archiveBlock} aria-haspopup="dialog" aria-disabled={ownerBusy || busy || !!archiveBlock}
        onClick={(event) => begin(event, "archive")}><ArchiveIcon /></button>}
      <dialog ref={dialog} className="card-workflow-dialog" aria-labelledby={headingId}
        aria-describedby={mode === "archive" ? archiveDescriptionId : undefined}
        onCancel={(event) => {
          event.stopPropagation();
          event.preventDefault();
          if (!pending.current) dismiss();
        }}
        onClose={() => {
          if (!dialog.current?.open) setMode(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") event.stopPropagation();
          // Pressing Enter in a draft field must not implicitly confirm a workflow.
          if (event.key === "Enter" && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing) {
            event.preventDefault();
          }
        }}>
        {mode && <>
          <h1 id={headingId}>{workflowLabels[mode]}</h1>
          <form aria-labelledby={headingId} onSubmit={submit}>
            <div className="card-workflow-fields">
              {needsLatestVersion && <div className="inline-conflict" role="alert">
                <span>The card changed. Review the current details before confirming.</span>
                <button type="button" aria-disabled={busy} onClick={() => {
                  if (!pending.current) { setBaseVersion(card.version); setConflict(false); }
                }}>Use latest version</button>
              </div>}
              {mode === "merge" && <>
                <p className="empty-copy">The selected source moves to Archive. The kept card combines both descriptions and tags unless you provide replacements.</p>
                <label>Card to merge<select autoFocus value={mergeSource} onChange={(event) => setMergeSource(event.currentTarget.value)} required>
                  <option value="">Choose a card</option>
                  {board.cards.filter((candidate) => candidate.id !== card.id && !candidate.archivedAt).map((candidate) => (
                    <option key={candidate.id} value={candidate.id} disabled={candidate.attention !== null}>
                      {candidate.title}{candidate.attention ? " — unresolved attention" : ""}
                    </option>
                  ))}
                </select></label>
                <label>Replacement description (optional)<textarea value={mergeDescription} onChange={(event) => setMergeDescription(event.currentTarget.value)} rows={3} /></label>
                <label>Replacement tags (optional, one per line)<textarea value={mergeTags} onChange={(event) => setMergeTags(event.currentTarget.value)} rows={3} /></label>
                {sourceCard && <p className="card-workflow-review">Merge <strong>{sourceCard.title}</strong> into <strong>{card.title}</strong>. The source will be archived.</p>}
              </>}
              {mode === "split" && <>
                <label>Remaining description (optional)<textarea autoFocus value={remainingDescription} onChange={(event) => setRemainingDescription(event.currentTarget.value)} rows={3} /></label>
                <div className="split-children">
                  {children.map((child, index) => <fieldset key={index}><legend>New child {index + 1}</legend>
                    <label>Title<input value={child.title} onChange={(event) => updateChild(index, "title", event.currentTarget.value)} required /></label>
                    <label>Lane (optional)<input value={child.lane} placeholder={card.lane} onChange={(event) => updateChild(index, "lane", event.currentTarget.value)} /></label>
                    <label>Description (optional)<textarea value={child.description} onChange={(event) => updateChild(index, "description", event.currentTarget.value)} rows={2} /></label>
                    <label>Tags (optional, one per line)<textarea value={child.tags} onChange={(event) => updateChild(index, "tags", event.currentTarget.value)} rows={2} /></label>
                    {children.length > 1 && <button type="button" onClick={() => setChildren((current) => current.filter((_, childIndex) => childIndex !== index))}>Remove child {index + 1}</button>}
                  </fieldset>)}
                </div>
                {children.length < 9 && <button type="button" className="card-workflow-add" onClick={() => setChildren((current) => [...current, emptyChild])}>Add another child</button>}
                <div className="card-workflow-review">
                  <p>These cards will be added to New under <strong>{card.title}</strong>.</p>
                  <ul aria-label="Proposed cards">{children.map((child, index) => (
                    <li key={index}>{child.title.trim() || `Untitled child ${index + 1}`}</li>
                  ))}</ul>
                </div>
              </>}
              {mode === "archive" && <>
                <p id={archiveDescriptionId}>Archive <strong>{card.title}</strong>? Its history stays available in Archive.</p>
                {archiveBlock && <p className="form-error" role="alert">{archiveBlock}</p>}
              </>}
              {error && <p className="form-error" role="alert">{error}</p>}
            </div>
            <div className="card-workflow-footer">
              <button ref={cancel} type="button" autoFocus={mode === "archive"} aria-disabled={busy}
                onClick={() => { if (!pending.current) dismiss(); }}>Cancel</button>
              <button type="submit" className={mode === "archive" ? "card-workflow-confirm-archive" : "primary-button"}
                aria-disabled={commitDisabled}>{commitLabel}</button>
            </div>
          </form>
        </>}
      </dialog>
    </div>
  );
}
