import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CardAgentActivity } from "./AgentActivity";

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
