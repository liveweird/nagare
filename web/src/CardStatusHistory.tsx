import { useEffect, useId, useState } from "react";
import type { NagareApi } from "./api";
import { useColumnColors } from "./columnColors";
import { STATUS_LABEL, type Card, type CardStatusVisit } from "./types";
import "./card-status-history.css";

const HISTORY_DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const UNITS = [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1_000]] as const;

interface TimedVisit extends CardStatusVisit {
  start: number;
  end: number | null;
}

function durationLabel(milliseconds: number): string {
  let remaining = milliseconds;
  const parts: string[] = [];
  for (const [label, size] of UNITS) {
    const count = Math.floor(remaining / size);
    if (count) parts.push(`${count}${label}`);
    if (parts.length === 2) break;
    remaining %= size;
  }
  return parts.join(" ") || "<1s";
}

function parseVisit(visit: CardStatusVisit): TimedVisit {
  const start = Date.parse(visit.startedAt);
  const end = visit.endedAt === null ? null : Date.parse(visit.endedAt);
  if (!Number.isFinite(start) || (end !== null && (!Number.isFinite(end) || end < start))) {
    throw new Error("Invalid status history timestamps");
  }
  return { ...visit, start, end };
}

function StatusChart({ project, visits }: { project: string; visits: TimedVisit[] }) {
  const columnColors = useColumnColors(project);
  const [now, setNow] = useState(Date.now);
  const first = visits[0];
  const last = visits[visits.length - 1];
  const ongoing = last.endedAt === null;
  useEffect(() => {
    if (!ongoing) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [ongoing]);

  const finish = last.end ?? Math.max(now, last.start);
  const span = Math.max(1, finish - first.start);
  return (
    <>
      <div className="status-history-axis">
        <div className="status-history-scale">
          <time dateTime={first.startedAt}>{HISTORY_DATE.format(first.start)}</time>
          {last.endedAt === null ? <span>Now</span> : <time dateTime={last.endedAt}>{HISTORY_DATE.format(finish)}</time>}
        </div>
      </div>
      <ol className="status-history-rows" role="list">
        {visits.map((visit, index) => {
          const end = visit.end ?? finish;
          const duration = end - visit.start;
          return (
            <li className="status-history-row" key={`${visit.startedAt}:${index}`}>
              <div className="status-history-label">
                <strong>{STATUS_LABEL[visit.status]}</strong>
                <span>{durationLabel(duration)}{visit.endedAt === null ? " · Ongoing" : ""}</span>
              </div>
              <div className="status-history-track" aria-hidden="true">
                <span className="status-history-bar" data-column-color={columnColors[visit.status]} data-ongoing={visit.endedAt === null || undefined} style={{
                  marginInlineStart: `${(visit.start - first.start) * 100 / span}%`,
                  inlineSize: `${duration * 100 / span}%`,
                }} />
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}

type HistoryResult = { key: string; visits: TimedVisit[] | null };

export function CardStatusHistory({ api, project, card }: {
  api: NagareApi;
  project: string;
  card: Pick<Card, "id" | "version" | "status" | "statusSince" | "archivedAt">;
}) {
  const heading = useId();
  const [result, setResult] = useState<HistoryResult>();
  const [retry, setRetry] = useState(0);
  const key = JSON.stringify([project, card.id, card.version, card.status, card.statusSince, card.archivedAt, retry]);
  const visible = result?.key === key ? result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void api.cardStatusHistory(project, card.id, controller.signal).then(({ visits }) => {
      if (!controller.signal.aborted) setResult({ key, visits: visits.map(parseVisit) });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, visits: null });
    });
    return () => controller.abort();
  }, [api, project, card.id, key]);

  return (
    <section className="details-section status-history" aria-labelledby={heading}>
      <h3 id={heading}>Status history</h3>
      {!visible ? <p className="empty-copy">Loading status history…</p> : visible.visits === null ? (
        <div className="status-history-error">
          <p className="empty-copy">Could not load status history.</p>
          <button type="button" onClick={() => setRetry((previous) => previous + 1)}>Retry status history</button>
        </div>
      ) : visible.visits.length === 0 ? <p className="empty-copy">No status history yet.</p> : <StatusChart project={project} visits={visible.visits} />}
    </section>
  );
}
