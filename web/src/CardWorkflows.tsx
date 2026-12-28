import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, type NagareApi } from "./api";
import type { Board, Card } from "./types";

interface ChildDraft { title: string; lane: string; description: string; tags: string }

const emptyChild: ChildDraft = { title: "", lane: "", description: "", tags: "" };

function parseTags(value: string): string[] | null {
  const tags = value.split(/\r\n?|\n/).map((tag) => tag.trim()).filter(Boolean);
  return tags.length <= 10 && tags.every((tag) => Array.from(tag).length <= 40) && new Set(tags).size === tags.length ? tags : null;
}

export function CardWorkflows({ api, project, card, board, onUpdated, onBoardChanged, onError }: {
  api: NagareApi; project: string; card: Card; board: Board;
  onUpdated: (card: Card) => void; onBoardChanged: () => void; onError: (error: unknown) => void;
}) {
  const [mode, setMode] = useState<"merge" | "split" | null>(null);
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
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!mode) setBaseVersion(card.version);
  }, [card.version, mode]);

  const begin = (next: "merge" | "split") => {
    setMode(next); setBaseVersion(card.version); setConflict(false); setError(null);
  };
  const updateChild = (index: number, field: keyof ChildDraft, value: string) => {
    setChildren((current) => current.map((child, childIndex) => childIndex === index ? { ...child, [field]: value } : child));
  };
  const fail = (reason: unknown) => {
    if (reason instanceof ApiError && reason.type === "urn:nagare:problem:stale-card") setConflict(true);
    else if (reason instanceof ApiError && reason.status < 500) setError(reason.message);
    else onError(reason);
  };
  const sourceCard = board.cards.find((candidate) => candidate.id === mergeSource);

  const merge = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current || !sourceCard) return;
    const tags = mergeTags.trim() ? parseTags(mergeTags) : undefined;
    if (mergeTags.trim() && !tags) { setError("Use up to 10 unique tags, one per line and at most 40 characters each."); return; }
    pending.current = true; setBusy(true); setConflict(false); setError(null);
    try {
      const result = await api.mergeCard(project, card.id, {
        expectedVersion: baseVersion, sourceCardId: sourceCard.id, sourceExpectedVersion: sourceCard.version,
        ...(mergeDescription.trim() ? { description: mergeDescription.trim() } : {}), ...(tags ? { tags } : {}),
      });
      onUpdated(result.card); onBoardChanged(); setMode(null); setMergeSource(""); setMergeDescription(""); setMergeTags("");
    } catch (reason) { fail(reason); }
    finally { pending.current = false; setBusy(false); }
  };

  const split = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current || children.length < 1 || children.length > 9) return;
    const parsed = children.map((child) => ({ child, tags: child.tags.trim() ? parseTags(child.tags) : undefined }));
    if (parsed.some(({ child, tags }) => child.tags.trim() && !tags)) { setError("Use up to 10 unique tags per child, one per line and at most 40 characters each."); return; }
    if (children.some((child) => !child.title.trim())) { setError("Every new child needs a title."); return; }
    pending.current = true; setBusy(true); setConflict(false); setError(null);
    try {
      const result = await api.splitCard(project, card.id, {
        expectedVersion: baseVersion,
        ...(remainingDescription.trim() ? { remainingDescription: remainingDescription.trim() } : {}),
        cards: parsed.map(({ child, tags }) => ({ title: child.title.trim(), ...(child.lane.trim() ? { lane: child.lane.trim() } : {}), ...(child.description.trim() ? { description: child.description.trim() } : {}), ...(tags ? { tags } : {}) })),
      });
      onUpdated(result.card); onBoardChanged(); setMode(null); setRemainingDescription(""); setChildren([emptyChild]);
    } catch (reason) { fail(reason); }
    finally { pending.current = false; setBusy(false); }
  };

  return (
    <section className="details-section card-workflows" onKeyDown={(event) => {
      if (!mode || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel.current?.focus();
    }}>
      <div className="details-heading"><h3>Card workflows</h3>{mode && <button ref={cancel} type="button" onClick={() => setMode(null)}>Cancel</button>}</div>
      {!mode && <div className="workflow-actions"><button type="button" onClick={() => begin("merge")}>Merge another card</button><button type="button" onClick={() => begin("split")}>Split into cards</button></div>}
      {mode && (conflict || card.version !== baseVersion) && <div className="inline-conflict" role="alert"><span>This card changed. Your workflow draft is still here.</span><button type="button" onClick={() => { setBaseVersion(card.version); setConflict(false); }}>Use latest version</button></div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {mode === "merge" && <form onSubmit={(event) => void merge(event)}>
        <p className="empty-copy">The selected card will be archived. Descriptions and tags are combined unless you provide replacements.</p>
        <label>Card to merge<select value={mergeSource} onChange={(event) => setMergeSource(event.currentTarget.value)} required><option value="">Choose a card</option>{board.cards.filter((candidate) => candidate.id !== card.id).map((candidate) => <option key={candidate.id} value={candidate.id} disabled={candidate.attention !== null}>{candidate.title}{candidate.attention ? " — unresolved attention" : ""}</option>)}</select></label>
        <label>Replacement description (optional)<textarea value={mergeDescription} onChange={(event) => setMergeDescription(event.currentTarget.value)} rows={3} /></label>
        <label>Replacement tags (optional, one per line)<textarea value={mergeTags} onChange={(event) => setMergeTags(event.currentTarget.value)} rows={3} /></label>
        <button className="primary-button" aria-disabled={busy || !mergeSource}>{busy ? "Merging…" : "Merge cards"}</button>
      </form>}
      {mode === "split" && <form onSubmit={(event) => void split(event)}>
        <label>Remaining description (optional)<textarea value={remainingDescription} onChange={(event) => setRemainingDescription(event.currentTarget.value)} rows={3} /></label>
        <div className="split-children">
          {children.map((child, index) => <fieldset key={index}><legend>New child {index + 1}</legend>
            <label>Title<input value={child.title} onChange={(event) => updateChild(index, "title", event.currentTarget.value)} required /></label>
            <label>Lane (optional)<input value={child.lane} placeholder={card.lane} onChange={(event) => updateChild(index, "lane", event.currentTarget.value)} /></label>
            <label>Description (optional)<textarea value={child.description} onChange={(event) => updateChild(index, "description", event.currentTarget.value)} rows={2} /></label>
            <label>Tags (optional, one per line)<textarea value={child.tags} onChange={(event) => updateChild(index, "tags", event.currentTarget.value)} rows={2} /></label>
            {children.length > 1 && <button type="button" onClick={() => setChildren((current) => current.filter((_, childIndex) => childIndex !== index))}>Remove child {index + 1}</button>}
          </fieldset>)}
        </div>
        <div className="form-actions">{children.length < 9 && <button type="button" onClick={() => setChildren((current) => [...current, emptyChild])}>Add another child</button>}<button className="primary-button" aria-disabled={busy}>{busy ? "Splitting…" : `Split into ${children.length} ${children.length === 1 ? "card" : "cards"}`}</button></div>
      </form>}
    </section>
  );
}
