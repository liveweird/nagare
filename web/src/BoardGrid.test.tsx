import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NagareApi } from "./api";
import { BoardGrid } from "./BoardGrid";
import { ProjectTools } from "./ProjectTools";
import type { Card } from "./types";

const card: Card = { id: "42", title: "Review checkout flow", status: "done", lane: "Checkout", rank: 1, version: 1,
  description: "", tags: [], attention: null, commentCount: 0 };

describe("BoardGrid", () => {
  afterEach(() => { cleanup(); window.localStorage.clear(); });

  it("updates the selected board's color, restores it after remount, and resets it", async () => {
    const user = userEvent.setup();
    const readBoard = (project: string) => within(screen.getByRole("region", { name: `${project} Kanban board` }));
    const readyHeading = (project: string) => readBoard(project).getByRole("heading", { name: "Ready" }).closest("header");
    const board = (projectSlug: string, projectName: string) => <BoardGrid key={projectSlug} projectSlug={projectSlug} projectName={projectName}
      cards={[]} lanes={[]} showLines={false} onMoveCard={vi.fn()} renderCard={(item) => item.title} />;
    const tools = <ProjectTools api={new NagareApi("owner")} project={{ slug: "website", name: "Website" }} cards={[]} initialView="columns"
      onClose={vi.fn()} onOpenCard={vi.fn()} onBoardChanged={vi.fn()} />;
    const screenView = <>{board("website", "Website")}{board("platform", "Platform")}{tools}</>;
    const initial = render(screenView);

    await user.selectOptions(screen.getByLabelText("Ready", { exact: true }), "green");
    await user.selectOptions(screen.getByLabelText("On hold", { exact: true }), "blue");
    expect(readyHeading("Website")).toHaveAttribute("data-column-color", "green");
    expect(readyHeading("Platform")).not.toHaveAttribute("data-column-color");
    expect(readBoard("Website").getByRole("button", { name: "Expand On hold" }).closest("header"))
      .toHaveAttribute("data-column-color", "blue");

    initial.unmount();
    render(screenView);
    expect(screen.getByLabelText("Ready", { exact: true })).toHaveValue("green");
    expect(readyHeading("Website")).toHaveAttribute("data-column-color", "green");
    await user.click(screen.getByRole("button", { name: "Reset column colors" }));
    expect(screen.getByLabelText("Ready", { exact: true })).toHaveValue("default");
    expect(screen.getByLabelText("On hold", { exact: true })).toHaveValue("default");
    expect(readyHeading("Website")).not.toHaveAttribute("data-column-color");
  });

  it("reveals the selected card's collapsed lane and status and respects subsequent manual toggles", async () => {
    const user = userEvent.setup();
    const board = (cards: Card[], selectedId?: string) => <BoardGrid projectSlug="website" projectName="Website" cards={cards}
      lanes={["Checkout"]} showLines={false} selectedId={selectedId} onMoveCard={vi.fn()} renderCard={(item) => item.title} />;
    const { rerender } = render(board([card]));
    const lane = screen.getByRole("button", { name: /^Checkout\b/ });
    expect(screen.getByRole("button", { name: "Expand Done" })).toBeInTheDocument();
    await user.click(lane);
    expect(lane).toHaveAttribute("aria-expanded", "false");

    rerender(board([card], card.id));
    expect(screen.getByLabelText("Status")).toHaveValue("done");
    expect(screen.getByRole("button", { name: "Collapse Done" })).toBeInTheDocument();
    expect(lane).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(card.title)).toBeInTheDocument();

    await user.click(lane);
    rerender(board([{ ...card, version: 2 }], card.id));
    expect(lane).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(card.title)).not.toBeInTheDocument();
  });
});
