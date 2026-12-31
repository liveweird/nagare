import { useEffect, useId, useState } from "react";
import "./connection-status.css";

type Phase = "checking" | "reachable" | "unreachable";

interface Connection {
  phase: Phase;
  lastSuccess?: Date;
  reason?: string;
}

const LABEL: Record<Phase, string> = {
  checking: "Checking backend connection",
  reachable: "Backend reachable",
  unreachable: "Backend unreachable",
};

const SYMBOL: Record<Phase, string> = {
  checking: "M5 8h.01M8 8h.01M11 8h.01",
  reachable: "m5 8 2 2 4-4",
  unreachable: "m6 6 4 4m0-4-4 4",
};

const CHECK_INTERVAL_MS = 15_000;
const RETRY_INTERVAL_MS = 5_000;
const CHECK_TIMEOUT_MS = 4_000;

async function checkFailure(signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch("/healthz", {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal,
    });
    if (!response.ok) return `Health check returned HTTP ${response.status}.`;
    const health = await response.json().catch(() => null) as { status?: unknown } | null;
    signal.throwIfAborted();
    return health?.status === "ok" ? null : "Unexpected health check response.";
  } catch {
    return signal.aborted ? "Health check timed out." : "Could not reach the Nagare backend.";
  }
}

function useBackendConnection() {
  const [connection, setConnection] = useState<Connection>({ phase: "checking" });

  useEffect(() => {
    let active = true;
    let pending: AbortController | undefined;
    let timeout: number | undefined;
    let nextCheck: number | undefined;

    async function check() {
      if (pending || document.visibilityState === "hidden") return;
      window.clearTimeout(nextCheck);
      setConnection((current) => current.phase === "unreachable" ? { ...current, phase: "checking" } : current);

      pending = new AbortController();
      const request = pending;
      timeout = window.setTimeout(() => request.abort(), CHECK_TIMEOUT_MS);
      const reason = await checkFailure(request.signal);
      if (!active) return;
      window.clearTimeout(timeout);
      pending = undefined;

      if (reason) {
        setConnection((current) => ({ ...current, phase: "unreachable", reason }));
      } else {
        setConnection({ phase: "reachable", lastSuccess: new Date() });
      }
      nextCheck = window.setTimeout(recheck, reason ? RETRY_INTERVAL_MS : CHECK_INTERVAL_MS);
    }

    function recheck() {
      void check();
    }

    window.addEventListener("online", recheck);
    window.addEventListener("offline", recheck);
    document.addEventListener("visibilitychange", recheck);
    recheck();
    return () => {
      active = false;
      pending?.abort();
      window.clearTimeout(timeout);
      window.clearTimeout(nextCheck);
      window.removeEventListener("online", recheck);
      window.removeEventListener("offline", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, []);

  return connection;
}

export function ConnectionStatus() {
  const { phase, lastSuccess, reason } = useBackendConnection();
  const id = useId();
  const labelId = `${id}-label`;
  const tooltipId = `${id}-tooltip`;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const showTooltip = (hovered || focused) && !dismissed;
  const label = LABEL[phase];

  useEffect(() => {
    if (!showTooltip) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") setDismissed(true);
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [showTooltip]);

  return (
    <span className="connection-status"
      onPointerEnter={() => { setHovered(true); setDismissed(false); }}
      onPointerLeave={() => setHovered(false)}>
      <span className="connection-status-indicator" data-phase={phase} role="status" tabIndex={0}
        aria-labelledby={labelId} aria-describedby={tooltipId}
        onFocus={() => { setFocused(true); setDismissed(false); }}
        onBlur={() => setFocused(false)}>
        <span className="sr-only" id={labelId}>{label}</span>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="7" />
          <path d={SYMBOL[phase]} />
        </svg>
      </span>
      <span className="connection-status-tooltip" id={tooltipId} role="tooltip" hidden={!showTooltip}>
        <strong>{label}</strong>
        {reason && <span>{reason}</span>}
        {lastSuccess && <span>Last successful check <time dateTime={lastSuccess.toISOString()}>
          {lastSuccess.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
        </time>.</span>}
      </span>
    </span>
  );
}
