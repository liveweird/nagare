import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { NagareApi } from "./api";
import type { AgentToken, Project } from "./types";

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

function timestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value;
}

export function ProjectAgentTokens({ api, project, onClose }: { api: NagareApi; project: Project; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const secretInput = useRef<HTMLInputElement>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const session = useRef(0);
  const readSequence = useRef(0);
  const pendingRead = useRef(false);
  const pendingWrite = useRef(false);
  const pendingCreate = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const [tokens, setTokens] = useState<AgentToken[]>([]);
  const [label, setLabel] = useState("");
  const [issuedSecret, setIssuedSecret] = useState<{ credentialId: string; token: string } | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const mcpUrl = new URL("/mcp", window.location.href).toString();
  const mutationBusy = creating || revoking !== null;

  const loadTokens = async () => {
    if (pendingRead.current || pendingWrite.current) return;
    const activeSession = session.current;
    const activeRead = ++readSequence.current;
    pendingRead.current = true;
    setLoading(true);
    setError(null);
    try {
      const loaded = await api.agentTokens(project.slug);
      if (session.current !== activeSession || readSequence.current !== activeRead) return;
      setTokens(loaded);
    } catch (reason) {
      if (session.current === activeSession && readSequence.current === activeRead) setError(message(reason));
    } finally {
      if (readSequence.current === activeRead) pendingRead.current = false;
      if (session.current === activeSession && readSequence.current === activeRead) setLoading(false);
    }
  };

  useEffect(() => {
    session.current += 1;
    dialog.current?.showModal();
    void loadTokens();
    return () => {
      session.current += 1;
      readSequence.current += 1;
      pendingRead.current = false;
    };
  // This component is keyed by project, so reads belong to this mount only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, project.slug]);

  const close = () => {
    if (pendingCreate.current) {
      setError("Wait for token creation to finish before closing.");
      return;
    }
    if (issuedSecret && !secretCopied && !window.confirm("Hide this agent token and close? It will not be shown again.")) return;
    session.current += 1;
    setIssuedSecret(null);
    setSecretCopied(false);
    setCopyStatus(null);
    onClose();
  };

  const createToken = async (event: FormEvent) => {
    event.preventDefault();
    if (pendingWrite.current || pendingRead.current || loading || issuedSecret) return;
    const trimmedLabel = label.trim();
    if (!trimmedLabel) return;
    const activeSession = session.current;
    pendingWrite.current = true;
    pendingCreate.current = true;
    setCreating(true);
    setError(null);
    setCopyStatus(null);
    try {
      const created = await api.createAgentToken(project.slug, trimmedLabel, AbortSignal.timeout(10_000));
      if (session.current !== activeSession) return;
      setTokens((current) => [created.credential, ...current.filter((token) => token.id !== created.credential.id)]);
      setLabel("");
      setIssuedSecret({ credentialId: created.credential.id, token: created.token });
      setSecretCopied(false);
      setError(null);
    } catch (reason) {
      if (session.current === activeSession) {
        const timedOut = reason instanceof DOMException && reason.name === "TimeoutError";
        setError(timedOut ? "Token creation timed out. Check existing tokens before trying again." : message(reason));
      }
    } finally {
      pendingCreate.current = false;
      pendingWrite.current = false;
      if (session.current === activeSession) setCreating(false);
    }
  };

  const revokeToken = async (token: AgentToken) => {
    if (pendingWrite.current || pendingRead.current || loading || token.revokedAt) return;
    if (!window.confirm(`Revoke agent token “${token.label}”? Agents using it will lose access to ${project.name}.`)) return;
    const activeSession = session.current;
    pendingWrite.current = true;
    setRevoking(token.id);
    setError(null);
    try {
      const revoked = await api.revokeAgentToken(project.slug, token.id);
      if (session.current !== activeSession) return;
      setTokens((current) => current.map((item) => item.id === revoked.id ? revoked : item));
      setIssuedSecret((current) => current?.credentialId === revoked.id ? null : current);
    } catch (reason) {
      if (session.current === activeSession) setError(message(reason));
    } finally {
      pendingWrite.current = false;
      if (session.current === activeSession) setRevoking(null);
    }
  };

  const copySecret = async () => {
    if (!issuedSecret) return;
    const activeSession = session.current;
    setCopyStatus(null);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(issuedSecret.token);
      if (session.current !== activeSession) return;
      setSecretCopied(true);
      setCopyStatus("Agent token copied.");
    } catch {
      if (session.current !== activeSession) return;
      secretInput.current?.focus();
      secretInput.current?.select();
      setCopyStatus("Agent token selected. Copy it manually.");
    }
  };

  return (
    <dialog ref={dialog} className="agent-token-dialog" aria-labelledby={titleId} aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); close(); }} onClose={close}>
      <header>
        <div>
          <h2 id={titleId}>Agent tokens for {project.name}</h2>
          <p id={descriptionId}>Create project-scoped credentials for agents using this MCP server.</p>
        </div>
        <button type="button" className="close-button" aria-label="Close agent tokens" aria-disabled={creating} onClick={close}>×</button>
      </header>

      <div className="agent-token-body">
        <label>MCP URL<input value={mcpUrl} readOnly /></label>

        <form className="agent-token-create" onSubmit={(event) => void createToken(event)}>
          <label>Label<input ref={labelInput} value={label} onChange={(event) => setLabel(event.currentTarget.value)} autoFocus required /></label>
          <button type="submit" className="primary-button" aria-disabled={loading || mutationBusy || issuedSecret !== null}>{creating ? "Creating…" : "Create token"}</button>
        </form>
        {issuedSecret && <p className="agent-token-create-note">Hide the issued token before creating another.</p>}

        {issuedSecret && (
          <section className="agent-token-secret" aria-labelledby={`${titleId}-secret`}>
            <h3 id={`${titleId}-secret`}>Copy this token now</h3>
            <p>It is shown once and cannot be recovered after this dialog closes.</p>
            <div>
              <label>Agent token<input ref={secretInput} value={issuedSecret.token} readOnly /></label>
              <button type="button" onClick={() => void copySecret()}>Copy agent token</button>
            </div>
            {copyStatus && <p role="status">{copyStatus}</p>}
            <button type="button" className="hide-agent-token" onClick={() => {
              setIssuedSecret(null);
              setSecretCopied(false);
              setCopyStatus(null);
              window.setTimeout(() => labelInput.current?.focus(), 0);
            }}>Hide token</button>
          </section>
        )}

        {error && <p className="form-error" role="alert">{error}</p>}

        <section className="agent-token-list" aria-labelledby={`${titleId}-list`}>
          <div className="agent-token-list-heading">
            <h3 id={`${titleId}-list`}>Existing tokens</h3>
            {!loading && error && <button type="button" aria-disabled={mutationBusy}
              onClick={() => { if (!mutationBusy) void loadTokens(); }}>Retry loading tokens</button>}
          </div>
          {loading ? <p role="status">Loading agent tokens…</p> : tokens.length === 0 ? <p>No agent tokens yet.</p> : (
            <ul>
              {tokens.map((token) => (
                <li key={token.id}>
                  <div>
                    <strong>{token.label}</strong>
                    <span>Token #{token.id}</span>
                    <span>Created <time dateTime={token.createdAt}>{timestamp(token.createdAt)}</time></span>
                    {token.revokedAt && <span>Revoked <time dateTime={token.revokedAt}>{timestamp(token.revokedAt)}</time></span>}
                  </div>
                  <span className={token.revokedAt ? "token-status revoked" : "token-status"}>{token.revokedAt ? "Revoked" : "Active"}</span>
                  {!token.revokedAt && <button type="button" aria-label={`Revoke ${token.label}`} aria-disabled={loading || mutationBusy}
                    onClick={() => void revokeToken(token)}>{revoking === token.id ? "Revoking…" : "Revoke"}</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </dialog>
  );
}
