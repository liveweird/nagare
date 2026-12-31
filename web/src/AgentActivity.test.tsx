import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentActivityDetails, CardAgentActivity } from "./AgentActivity";
import type { Card } from "./types";

const card: Card = {
  id: "1", title: "Check usage", lane: "Board", status: "in_progress", rank: 1, version: 1,
  description: "", tags: [], attention: null, commentCount: 0,
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("marks a stale run unknown without a board refresh", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-27T12:07:59Z"));
  render(<CardAgentActivity run={{
    client: "claude_code", state: "active", startedAt: "2026-12-27T12:00:00Z",
    updatedAt: "2026-12-27T12:06:00Z", expiresAt: "2026-12-27T12:08:00Z",
    estimateMinutes: { min: 10, max: 20 }, usage: [],
  }} />);
  expect(screen.getByText("Active")).toBeInTheDocument();
  expect(screen.getByText(/~10–20m left/)).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1_000));
  expect(screen.getByText("Status unknown")).toBeInTheDocument();
  expect(screen.queryByText(/~10–20m left/)).not.toBeInTheDocument();
});

it("keeps a completed run from an earlier workflow phase out of the card footer", () => {
  render(<CardAgentActivity statusSince="2026-12-27T13:00:00Z" run={{
    client: "codex", state: "finished", startedAt: "2026-12-27T12:00:00Z",
    updatedAt: "2026-12-27T12:06:00Z", expiresAt: "2026-12-27T12:08:00Z",
    estimateMinutes: null, usage: [],
  }} />);
  expect(screen.queryByText("Run finished")).not.toBeInTheDocument();
});

it("keeps task totals while regrouping measured tokens by model and client", () => {
  render(<AgentActivityDetails card={{
    ...card,
    agentUsage: [
      { model: "Fable", inputTokens: 153, outputTokens: 22, cachedInputTokens: 18 },
      { model: null, inputTokens: 7, outputTokens: 1 },
    ],
    agentUsageByClient: [
      { client: "claude_code", model: "Fable", inputTokens: 131, outputTokens: 19, cachedInputTokens: 18 },
      { client: "codex", model: "Fable", inputTokens: 22, outputTokens: 3 },
      { client: "other", model: null, inputTokens: 7, outputTokens: 1 },
    ],
  }} />);

  const taskTotals = within(screen.getByLabelText("Task token totals"));
  for (const subtotal of ["160", "23", "183"]) expect(taskTotals.getByText(subtotal)).toBeInTheDocument();
  const breakdown = within(screen.getByRole("list", { name: "Token breakdown" }));
  expect(breakdown.getByText("Fable")).toBeInTheDocument();
  expect(breakdown.getByText("175")).toBeInTheDocument();
  const grouping = screen.getByRole("combobox", { name: "Group tokens by" });
  fireEvent.change(grouping, { target: { value: "client" } });
  const claude = within(breakdown.getByText("Claude Code").closest("li")!);
  expect(claude.getByText("150")).toBeInTheDocument();
  expect(claude.getByText("Cache read (input)")).toBeInTheDocument();
  expect(breakdown.getByText("Codex")).toBeInTheDocument();
  fireEvent.change(grouping, { target: { value: "model-client" } });
  expect(breakdown.getByText("Fable · Claude Code")).toBeInTheDocument();
  expect(breakdown.getByText("Fable · Codex")).toBeInTheDocument();
  expect(breakdown.getByText("Unknown model · Other client")).toBeInTheDocument();
  expect(taskTotals.getByText("183")).toBeInTheDocument();
});

it("shows when usage is unmeasured", () => {
  render(<AgentActivityDetails card={card} />);
  expect(screen.getByText("No token usage reported.")).toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "Group tokens by" })).not.toBeInTheDocument();
});
