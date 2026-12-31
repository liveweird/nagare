import { useEffect, useId, useState } from "react";
import { compactAge } from "./time";
import type { AgentRun, Card, TokenUsage } from "./types";

type RunState = AgentRun["state"] | "unknown";

const STATE_LABEL: Record<RunState, string> = {
  active: "Active",
  idle: "Idle",
  finished: "Run finished",
  unknown: "Status unknown",
};

const CLIENT_LABEL: Record<AgentRun["client"], string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  other: "Other client",
};

const TOKEN_COUNT = new Intl.NumberFormat();
const TOKEN_FIELDS = [
  ["inputTokens", "Input"],
  ["outputTokens", "Output"],
  ["cachedInputTokens", "Cache read (input)"],
  ["cacheWriteInputTokens", "Cache write (input)"],
  ["reasoningOutputTokens", "Reasoning (output)"],
] as const satisfies readonly [keyof TokenUsage, string][];

function displayState(run: AgentRun, now: number): RunState {
  if (run.state === "finished") return "finished";
  return now < Date.parse(run.expiresAt) ? run.state : "unknown";
}

function useRunTime(run: AgentRun | null | undefined): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!run || run.state === "finished") return;
    const now = Date.now();
    const remaining = Date.parse(run.expiresAt) - now;
    if (!(remaining > 0)) return;
    const elapsed = Math.max(0, now - Date.parse(run.startedAt));
    const nextMinute = 60_000 - (elapsed % 60_000);
    const timer = window.setTimeout(() => setTick((current) => current + 1), Math.min(remaining, nextMinute));
    return () => window.clearTimeout(timer);
  }, [run, tick]);
  return Date.now();
}

function RunSummary({ run, now }: { run: AgentRun; now: number }) {
  const state = displayState(run, now);
  const elapsed = state === "unknown" ? null : compactAge(run.startedAt, state === "finished" ? Date.parse(run.updatedAt) : now);
  const estimate = state === "active" ? run.estimateMinutes : null;
  return (
    <span className="run-summary" data-run-state={state}>
      <strong>{STATE_LABEL[state]}</strong>
      {elapsed && <span title={state === "finished" ? "Run duration" : "Time since this run started"}> · {elapsed} elapsed</span>}
      {estimate && <span> · ~{estimate.min === estimate.max ? estimate.min : `${estimate.min}–${estimate.max}`}m left</span>}
    </span>
  );
}

export function CardAgentActivity({ run, statusSince }: { run: AgentRun; statusSince?: string | null }) {
  const now = useRunTime(run);
  const state = displayState(run, now);
  if ((state === "finished" || state === "unknown") && statusSince && Date.parse(run.updatedAt) < Date.parse(statusSince)) return null;
  return <span className="card-agent-activity"><span className="sr-only">Agent activity. </span><RunSummary run={run} now={now} /></span>;
}

export function AgentActivityDetails({ card }: { card: Card }) {
  const { agentRun: run, agentUsage } = card;
  const usage = agentUsage ?? run?.usage ?? [];
  const totalTokens = agentUsage?.reduce(
    (total, model) => total + BigInt(model.inputTokens) + BigInt(model.outputTokens),
    0n,
  );
  const now = useRunTime(run);
  const heading = useId();
  if (!run && !usage.length) return null;
  return (
    <section className="details-section agent-activity" aria-labelledby={heading}>
      <h3 id={heading}>Agent activity</h3>
      {run && <div className="agent-activity-summary">
        <p>{CLIENT_LABEL[run.client]} <span aria-hidden="true">·</span> <RunSummary run={run} now={now} /></p>
        <p>Last reported <time dateTime={run.updatedAt}>{new Date(run.updatedAt).toLocaleString()}</time></p>
      </div>}
      {usage.length > 0 && <div className="agent-usage">
        <h4>Recorded tokens</h4>
        {totalTokens !== undefined && <p className="agent-usage-total">
          Total tokens <strong>{TOKEN_COUNT.format(totalTokens)}</strong>
        </p>}
        <ul role="list">
          {usage.map((tokens) => <li key={JSON.stringify(tokens.model)}>
            <strong>{tokens.model ?? "Unknown model"}</strong>
            <dl>
              {TOKEN_FIELDS.map(([field, label]) => {
                const count = tokens[field];
                return count == null ? null : <div key={field}><dt>{label}</dt><dd>{TOKEN_COUNT.format(count)}</dd></div>;
              })}
            </dl>
          </li>)}
        </ul>
      </div>}
    </section>
  );
}
