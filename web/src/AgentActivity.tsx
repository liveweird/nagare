import { useEffect, useId, useState } from "react";
import { compactAge } from "./time";
import type { AgentRun, Card, ClientTokenUsage, TokenUsage } from "./types";
import "./agent-usage.css";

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

type UsageField = (typeof TOKEN_FIELDS)[number][0];
type TokenTotals = Partial<Record<UsageField, bigint>> & { inputTokens: bigint; outputTokens: bigint };
type Grouping = "model" | "client" | "model-client";

function sumUsage(rows: readonly TokenUsage[]): TokenTotals {
  const totals: TokenTotals = { inputTokens: 0n, outputTokens: 0n };
  for (const row of rows) {
    for (const [field] of TOKEN_FIELDS) {
      const count = row[field];
      if (count != null) totals[field] = (totals[field] ?? 0n) + BigInt(count);
    }
  }
  return totals;
}

function clientGroups(usage: ClientTokenUsage[], grouping: Exclude<Grouping, "model">) {
  const groups = new Map<string, { label: string; rows: TokenUsage[] }>();
  for (const row of usage) {
    const client = CLIENT_LABEL[row.client];
    const key = grouping === "client" ? row.client : JSON.stringify([row.client, row.model]);
    const label = grouping === "client" ? client : `${row.model ?? "Unknown model"} · ${client}`;
    const group = groups.get(key);
    if (group) group.rows.push(row);
    else groups.set(key, { label, rows: [row] });
  }
  return Array.from(groups, ([key, group]) => ({ key, label: group.label, totals: sumUsage(group.rows) }));
}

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
  const { agentRun: run, agentUsage, agentUsageByClient } = card;
  const usage = agentUsage ?? run?.usage ?? [];
  const byClient = agentUsageByClient ?? [];
  const totals = sumUsage(usage);
  const [grouping, setGrouping] = useState<Grouping>("model");
  const selectedGrouping = byClient.length > 0 ? grouping : "model";
  const groups = selectedGrouping === "model"
    ? usage.map((row) => ({ key: JSON.stringify(row.model), label: row.model ?? "Unknown model", totals: sumUsage([row]) }))
    : clientGroups(byClient, selectedGrouping);
  const now = useRunTime(run);
  const heading = useId();
  const groupingId = useId();
  return (
    <section className="details-section agent-activity" aria-labelledby={heading}>
      <h3 id={heading}>Agent activity</h3>
      {run && <div className="agent-activity-summary">
        <p>{CLIENT_LABEL[run.client]} <span aria-hidden="true">·</span> <RunSummary run={run} now={now} /></p>
        <p>Last reported <time dateTime={run.updatedAt}>{new Date(run.updatedAt).toLocaleString()}</time></p>
      </div>}
      <div className="agent-usage">
        <h4>Recorded tokens</h4>
        {usage.length === 0 ? <p className="empty-copy">No token usage reported.</p> : <>
        <dl className="agent-usage-totals" aria-label={agentUsage ? "Task token totals" : "Latest run token totals"}>
          <div><dt>{agentUsage ? "Total tokens" : "Latest run tokens"}</dt><dd>{TOKEN_COUNT.format(totals.inputTokens + totals.outputTokens)}</dd></div>
          <div><dt>Input</dt><dd>{TOKEN_COUNT.format(totals.inputTokens)}</dd></div>
          <div><dt>Output</dt><dd>{TOKEN_COUNT.format(totals.outputTokens)}</dd></div>
        </dl>
        {byClient.length > 0 && <div className="agent-usage-grouping">
          <label htmlFor={groupingId}>Group tokens by</label>
          <select id={groupingId} value={selectedGrouping} onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "model" || value === "client" || value === "model-client") setGrouping(value);
          }}>
            <option value="model">Model</option>
            <option value="client">Agent client</option>
            <option value="model-client">Model and agent client</option>
          </select>
        </div>}
        <ul role="list" aria-label="Token breakdown">
          {groups.map((group) => <li key={group.key}>
            <strong>{group.label}</strong>
            <dl>
              <div><dt>Total</dt><dd>{TOKEN_COUNT.format(group.totals.inputTokens + group.totals.outputTokens)}</dd></div>
              {TOKEN_FIELDS.map(([field, label]) => {
                const count = group.totals[field];
                return count == null ? null : <div key={field}><dt>{label}</dt><dd>{TOKEN_COUNT.format(count)}</dd></div>;
              })}
            </dl>
          </li>)}
        </ul>
        </>}
      </div>
    </section>
  );
}
