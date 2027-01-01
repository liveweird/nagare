import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CardStatusHistory } from "./CardStatusHistory";
import { NagareApi } from "./api";
import { resetColumnColors, setColumnColor } from "./columnColors";
import type { CardStatusVisit } from "./types";

const card = { id: "355", status: "ready", version: 3 } as const;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps repeat visits distinct, scales bars on one axis, and updates the ongoing duration", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T13:00:00Z"));
  const api = new NagareApi("owner");
  vi.spyOn(api, "cardStatusHistory").mockResolvedValue({ visits: [
    { status: "ready", startedAt: "2026-12-31T09:00:00Z", endedAt: "2026-12-31T11:00:00Z" },
    { status: "in_progress", startedAt: "2026-12-31T11:00:00Z", endedAt: "2026-12-31T12:00:00Z" },
    { status: "ready", startedAt: "2026-12-31T12:00:00Z", endedAt: null },
  ] });

  await act(async () => { render(<CardStatusHistory api={api} project="nagare" card={card} />); });
  const history = within(screen.getByRole("region", { name: "Status history" }));
  const rows = history.getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]).getByText("Ready")).toBeInTheDocument();
  expect(within(rows[0]).getByText("2h")).toBeInTheDocument();
  expect(within(rows[1]).getByText("In progress")).toBeInTheDocument();
  expect(within(rows[2]).getByText("Ready")).toBeInTheDocument();
  expect(within(rows[2]).getByText("1h · Ongoing")).toBeInTheDocument();
  expect(rows.map((row) => row.querySelector<HTMLElement>(".status-history-bar")?.style.inlineSize)).toEqual(["50%", "25%", "25%"]);
  expect(rows.map((row) => row.querySelector<HTMLElement>(".status-history-bar")?.style.marginInlineStart)).toEqual(["0%", "50%", "75%"]);

  act(() => vi.advanceTimersByTime(5_000));
  expect(within(rows[2]).getByText("1h 5s · Ongoing")).toBeInTheDocument();
});

it("updates an open chart when its project's column color changes", async () => {
  const project = "history-color-check";
  const api = new NagareApi("owner");
  const read = vi.spyOn(api, "cardStatusHistory").mockResolvedValue({ visits: [
    { status: "ready", startedAt: "2026-12-31T09:00:00Z", endedAt: "2026-12-31T10:00:00Z" },
  ] });
  render(<CardStatusHistory api={api} project={project} card={card} />);

  const row = await screen.findByRole("listitem");
  const bar = row.querySelector(".status-history-bar");
  expect(bar).not.toHaveAttribute("data-column-color");
  act(() => setColumnColor(project, "ready", "amber"));
  expect(bar).toHaveAttribute("data-column-color", "amber");
  act(() => resetColumnColors(project));
  expect(bar).not.toHaveAttribute("data-column-color");
  expect(read).toHaveBeenCalledTimes(1);
});

it("aborts an old card read and ignores its late response when changing card or project", async () => {
  const api = new NagareApi("owner");
  let resolveOriginal!: (value: { visits: CardStatusVisit[] }) => void;
  const original = new Promise<{ visits: CardStatusVisit[] }>((resolve) => { resolveOriginal = resolve; });
  const read = vi.spyOn(api, "cardStatusHistory").mockReturnValueOnce(original).mockResolvedValueOnce({ visits: [
    { status: "done", startedAt: "2026-12-31T09:00:00Z", endedAt: "2026-12-31T10:00:00Z" },
  ] });
  const { rerender } = render(<CardStatusHistory api={api} project="nagare" card={card} />);

  rerender(<CardStatusHistory api={api} project="other" card={{ ...card, id: "456", status: "done" }} />);
  expect(read.mock.calls[0][2]?.aborted).toBe(true);
  expect(read.mock.calls[1].slice(0, 2)).toEqual(["other", "456"]);
  expect(await screen.findByText("Done")).toBeInTheDocument();
  expect(screen.queryByText("Ongoing")).not.toBeInTheDocument();

  await act(async () => resolveOriginal({ visits: [
    { status: "ready", startedAt: "2026-12-31T08:00:00Z", endedAt: null },
  ] }));
  expect(screen.getByText("Done")).toBeInTheDocument();
  expect(screen.queryByText("Ready")).not.toBeInTheDocument();
});
