import { useEffect, useRef, useState } from "react";
import { ApiError, type NagareApi } from "./api";
import { errorMessage } from "./errors";
import type { ImportCandidate, ImportPreview, ImportSkip } from "./types";


const IMPORT_SKIP_LABEL: Record<ImportSkip["reason"], string> = {
  completed: "Completed task",
  "code-block": "Inside a code block",
  "not-a-task": "Not a task",
  "invalid-title": "Invalid title",
  "invalid-lane": "Invalid lane",
  "malformed-checkbox": "Malformed checkbox",
  "duplicate-source": "Duplicate in this source",
  "already-active": "Already active",
};

export function MarkdownImporter({ api, project, onImported, onCancel }: { api: NagareApi; project: string; onImported: (shouldRestoreFocus: boolean) => void; onCancel: () => void }) {
  const [source, setSource] = useState("");
  const [preview, setPreview] = useState<(ImportPreview & { source: string }) | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const mounted = useRef(true);
  const sourceRef = useRef(source);
  const previewSequence = useRef(0);
  const pendingImport = useRef(false);
  const retryImport = useRef<{ source: string; expectedCandidates: ImportCandidate[]; requestId: string } | null>(null);
  const fileSequence = useRef(0);
  const cancelButton = useRef<HTMLButtonElement>(null);
  sourceRef.current = source;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; previewSequence.current += 1; };
  }, []);
  const byteCount = new TextEncoder().encode(source).length;
  const lineCount = source ? source.split(/\r\n?|\n/).length : 0;
  const updateSource = (value: string) => {
    fileSequence.current += 1;
    sourceRef.current = value;
    previewSequence.current += 1;
    retryImport.current = null;
    setSource(value);
    setPreview(null);
    setPreviewBusy(false);
    setError(null);
    setResult(null);
  };
  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    const sequence = ++fileSequence.current;
    setError(null);
    if (!/\.(md|txt)$/i.test(file.name)) { setError("Choose a .md or .txt file."); return; }
    if (file.size > 16_384) { setError("Choose a file up to 16,384 bytes."); return; }
    try {
      const contents = await file.text();
      if (!mounted.current || fileSequence.current !== sequence) return;
      updateSource(contents);
    } catch (reason) {
      if (mounted.current && fileSequence.current === sequence) setError(errorMessage(reason));
    }
  };
  const requestPreview = async () => {
    if (previewBusy || !source.trim()) return;
    const requestedSource = source;
    const sequence = ++previewSequence.current;
    retryImport.current = null;
    setPreviewBusy(true);
    setPreview(null);
    setError(null);
    setResult(null);
    try {
      const response = await api.previewMarkdownImport(project, requestedSource);
      if (!mounted.current || previewSequence.current !== sequence || sourceRef.current !== requestedSource) return;
      setPreview({ ...response, source: requestedSource });
    } catch (reason) {
      if (mounted.current && previewSequence.current === sequence) setError(errorMessage(reason));
    } finally {
      if (mounted.current && previewSequence.current === sequence) setPreviewBusy(false);
    }
  };
  const importCards = async () => {
    if (pendingImport.current || !preview || preview.source !== source || preview.candidates.length === 0) return;
    const expectedCandidates = preview.candidates;
    const request = retryImport.current?.source === preview.source && retryImport.current.expectedCandidates === expectedCandidates
      ? retryImport.current
      : { source: preview.source, expectedCandidates, requestId: crypto.randomUUID() };
    retryImport.current = request;
    pendingImport.current = true;
    setImportBusy(true);
    setError(null);
    setResult(null);
    try {
      const receipt = await api.importMarkdown(project, request);
      const activeElement = document.activeElement;
      const shouldRestoreFocus = activeElement === document.body || activeElement instanceof HTMLButtonElement && activeElement.textContent?.startsWith("Import") === true;
      if (retryImport.current === request) retryImport.current = null;
      onImported(shouldRestoreFocus);
      if (mounted.current) {
        setSource((current) => current === request.source ? "" : current);
        setPreview((current) => current?.source === request.source ? null : current);
        setResult(`Imported ${receipt.cardIds.length} ${receipt.cardIds.length === 1 ? "card" : "cards"}.`);
      }
    } catch (reason) {
      const ambiguous = !(reason instanceof ApiError) || reason.status === 408 || reason.status >= 500;
      if (!ambiguous && retryImport.current === request) retryImport.current = null;
      if (mounted.current) {
        if (reason instanceof ApiError && reason.status === 409) {
          setPreview(null);
          setError("The board changed since this preview. Preview the Markdown again.");
        } else {
          setError(errorMessage(reason));
        }
      }
    } finally {
      pendingImport.current = false;
      if (mounted.current) setImportBusy(false);
    }
  };
  return (
    <section className="markdown-import" aria-labelledby="markdown-import-heading" onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (source || preview || previewBusy || importBusy) cancelButton.current?.focus();
      else onCancel();
    }}>
      <header><div><h2 id="markdown-import-heading">Import Markdown</h2><p>Preview unchecked tasks before adding them to this board.</p></div><button ref={cancelButton} type="button" onClick={onCancel}>Cancel</button></header>
      <form onSubmit={(event) => { event.preventDefault(); void requestPreview(); }}>
        <label htmlFor="markdown-backlog">Markdown backlog</label>
        <label className="import-file-label">Or choose a Markdown file (.md or .txt)<input type="file" accept=".md,.txt,text/markdown,text/plain" onChange={(event) => { void loadFile(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></label>
        <textarea id="markdown-backlog" value={source} onChange={(event) => updateSource(event.currentTarget.value)} rows={8} autoFocus />
        <div className="import-source-meta"><span>{byteCount.toLocaleString()} bytes · {lineCount} lines</span><span>Limits: 16,384 UTF-8 bytes, 500 lines, 50 candidates</span></div>
        <button className="primary-button" disabled={previewBusy || !source.trim()}>{previewBusy ? "Previewing…" : "Preview"}</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && <p className="import-result" role="status">{result}</p>}
      {preview && (
        <div className="import-preview">
          <section aria-labelledby="import-candidates-heading">
            <h3 id="import-candidates-heading">Candidates ({preview.candidates.length})</h3>
            {preview.candidates.length === 0 ? <p className="empty-copy">No cards are ready to import.</p> : (
              <ol aria-label="Import candidates">{preview.candidates.map((candidate) => <li key={`${candidate.line}:${candidate.title}`}><strong>{candidate.title}</strong><span>Lane {candidate.lane} · line {candidate.line}</span></li>)}</ol>
            )}
          </section>
          {preview.skipped.length > 0 && <section aria-labelledby="import-skipped-heading"><h3 id="import-skipped-heading">Skipped ({preview.skipped.length})</h3><ul aria-label="Skipped Markdown lines">{preview.skipped.map((item, index) => <li key={`${item.line}:${item.reason}:${index}`}><span>Line {item.line}</span><strong>{IMPORT_SKIP_LABEL[item.reason]}</strong></li>)}</ul></section>}
          <button className="primary-button" type="button" disabled={importBusy || preview.candidates.length === 0} onClick={() => void importCards()}>{importBusy ? "Importing…" : `Import ${preview.candidates.length} ${preview.candidates.length === 1 ? "card" : "cards"}`}</button>
        </div>
      )}
    </section>
  );
}
