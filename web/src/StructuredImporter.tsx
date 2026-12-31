import { useRef, useState, type FormEvent } from "react";
import { ApiError, type NagareApi } from "./api";
import { STATUSES, STATUS_LABEL, type StructuredImportCard } from "./types";

type ChecklistInput = { text: string; checked?: boolean; depth?: number; children?: ChecklistInput[] };

function parseCards(source: string): StructuredImportCard[] {
  const document: unknown = JSON.parse(source);
  if (!document || typeof document !== "object" || !Array.isArray((document as { cards?: unknown }).cards)) {
    throw new Error("The JSON must contain a cards array.");
  }
  const cards = (document as { cards: unknown[] }).cards;
  if (cards.length === 0 || cards.length > 500) throw new Error("The cards array must contain 1 to 500 cards.");
  const refs = new Set<string>();
  return cards.map((value, index) => {
    if (!value || typeof value !== "object") throw new Error(`Card ${index + 1} must be an object.`);
    const card = value as Record<string, unknown>;
    if (typeof card.ref !== "string" || !card.ref.trim()) throw new Error(`Card ${index + 1} needs a ref.`);
    if (refs.has(card.ref)) throw new Error(`Duplicate ref: ${card.ref}`);
    refs.add(card.ref);
    if (typeof card.title !== "string" || !card.title.trim()) throw new Error(`Card ${index + 1} needs a title.`);
    if (card.status !== undefined && !STATUSES.includes(card.status as typeof STATUSES[number])) throw new Error(`Card ${index + 1} has an unknown status.`);
    if (card.focused !== undefined && typeof card.focused !== "boolean") throw new Error(`Card ${index + 1} must set Focus to true or false.`);
    if (card.externalId !== undefined && card.externalId !== null && (typeof card.externalId !== "string" || card.externalId.length < 1 || card.externalId.length > 200)) throw new Error(`Card ${index + 1} has an invalid external ID.`);
    let checklist: StructuredImportCard["checklist"];
    if (card.checklist !== undefined) {
      if (!Array.isArray(card.checklist)) throw new Error(`Card ${index + 1} checklist must be an array.`);
      const ordered: { text: string; checked?: boolean; depth: number }[] = [];
      const flatten = (items: ChecklistInput[], depth: number) => {
        for (const item of items) {
          if (!item || typeof item.text !== "string" || !item.text.trim()) throw new Error(`Card ${index + 1} has an invalid checklist item.`);
          const itemDepth = item.depth ?? depth;
          const previousDepth = ordered.length ? ordered[ordered.length - 1].depth : -1;
          if (!Number.isInteger(itemDepth) || itemDepth < 0 || itemDepth > 8 || itemDepth > previousDepth + 1) {
            throw new Error(`Card ${index + 1} has an invalid checklist depth.`);
          }
          if (ordered.length === 100) throw new Error(`Card ${index + 1} exceeds 100 checklist items.`);
          ordered.push({ text: item.text.trim(), ...(item.checked !== undefined ? { checked: item.checked } : {}), depth: itemDepth });
          if (item.children !== undefined) {
            if (!Array.isArray(item.children)) throw new Error(`Card ${index + 1} checklist children must be an array.`);
            flatten(item.children, itemDepth + 1);
          }
        }
      };
      flatten(card.checklist as ChecklistInput[], 0);
      checklist = ordered;
    }
    const { ref, title, lane, description, tags, focused, status, completed, externalId, archived, parentRef, prerequisites } = card;
    return { ref, title, lane, description, tags, focused, status, completed, externalId, archived, parentRef, prerequisites, checklist } as StructuredImportCard;
  });
}

export function StructuredImporter({ api, project, onImported, onCancel }: { api: NagareApi; project: string; onImported: () => void; onCancel: () => void }) {
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<{ source: string; cards: StructuredImportCard[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const retry = useRef<{ source: string; requestId: string; cards: StructuredImportCard[] } | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const fileSequence = useRef(0);
  const updateSource = (value: string) => { fileSequence.current++; setSource(value); setPreview(null); setError(null); setResult(null); retry.current = null; };
  const loadFile = async (file?: File) => {
    if (!file) return;
    const sequence = ++fileSequence.current;
    if (!/\.json$/i.test(file.name)) { setError("Choose a .json file."); return; }
    try { const content = await file.text(); if (sequence === fileSequence.current) updateSource(content); }
    catch (reason) { if (sequence === fileSequence.current) setError(reason instanceof Error ? reason.message : "Unable to read the file."); }
  };
  const confirm = async () => {
    if (!preview || preview.source !== source || busy) return;
    const request = retry.current?.source === source ? retry.current : { ...preview, requestId: crypto.randomUUID() };
    retry.current = request;
    fileSequence.current++;
    setBusy(true); setError(null);
    try {
      const receipt = await api.importStructured(project, { requestId: request.requestId, cards: request.cards });
      retry.current = null; setPreview(null); setSource("");
      setResult(`Imported ${receipt.cardIds.length} ${receipt.cardIds.length === 1 ? "card" : "cards"}.`);
      onImported();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status < 500 && reason.status !== 408) retry.current = null;
      setError(reason instanceof Error ? reason.message : "Unable to import cards.");
    } finally { setBusy(false); }
  };
  const previewSource = (event: FormEvent) => {
    event.preventDefault();
    try { setPreview({ source, cards: parseCards(source) }); setError(null); setResult(null); }
    catch (reason) { setPreview(null); setError(reason instanceof Error ? reason.message : "Invalid JSON."); }
  };
  return <section className="markdown-import" aria-labelledby="structured-import-heading" onKeyDown={(event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (busy) return; if (source || preview) cancel.current?.focus(); else onCancel(); }
  }}>
    <header><div><h2 id="structured-import-heading">Import cards from JSON</h2><p>Preview card titles and statuses before adding them. Project history stays in the export.</p></div><button ref={cancel} type="button" disabled={busy} onClick={onCancel}>Cancel</button></header>
    <form onSubmit={previewSource}>
      <label className="import-file-label">Choose a JSON file<input type="file" disabled={busy} accept=".json,application/json" onChange={(event) => { void loadFile(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
      <label htmlFor="structured-json">Or paste JSON with a cards array</label>
      <textarea id="structured-json" disabled={busy} value={source} onChange={(event) => updateSource(event.currentTarget.value)} rows={8} autoFocus />
      <button className="primary-button" disabled={!source.trim() || busy}>Preview JSON</button>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {result && <p className="import-result" role="status">{result}</p>}
    {preview && <div className="import-preview"><section aria-labelledby="structured-candidates-heading">
      <h3 id="structured-candidates-heading">Cards ({preview.cards.length})</h3>
      <ol aria-label="JSON import candidates">{preview.cards.map((card) => <li key={card.ref}><strong>{card.title}</strong><span>{card.lane || "General"} · {STATUS_LABEL[card.status ?? (card.completed ? "done" : "new")]}{card.archived ? " · Archived" : ""}</span></li>)}</ol>
    </section><button className="primary-button" type="button" disabled={busy} onClick={() => void confirm()}>{busy ? "Importing…" : `Import ${preview.cards.length} ${preview.cards.length === 1 ? "card" : "cards"}`}</button></div>}
  </section>;
}
