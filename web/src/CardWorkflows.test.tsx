import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NagareApi } from "./api";
import { CardWorkflows } from "./CardWorkflows";
import type { Card } from "./types";

const target: Card = {
  id: "target", title: "Target card", lane: "General", status: "ready", rank: 1, version: 3,
  description: "Keep the draft", tags: [], attention: null, commentCount: 0,
};
const source: Card = { ...target, id: "source", title: "Source card", rank: 2, version: 5 };

function renderWorkflows(onOuterKeyDown = vi.fn()) {
  render(
    <div onKeyDown={onOuterKeyDown}>
      <CardWorkflows api={new NagareApi("owner-secret")} project="aleph" card={target} board={{ cards: [target, source] }}
        onUpdated={vi.fn()} onBoardChanged={vi.fn()} onError={vi.fn()} />
    </div>,
  );
  return onOuterKeyDown;
}

describe("CardWorkflows", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("keeps merge drafts inline for a non-stale conflict and contains Escape", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      type: "urn:nagare:problem:source-attention",
      detail: "Resolve the source card attention before merging it.",
    }), { status: 409, headers: { "Content-Type": "application/problem+json" } })));
    const outerKeyDown = renderWorkflows();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Merge another card" }));
    const workflows = screen.getByRole("heading", { name: "Card workflows" }).closest("section")!;
    await user.selectOptions(within(workflows).getByLabelText("Card to merge"), source.id);
    const description = within(workflows).getByLabelText("Replacement description (optional)");
    await user.type(description, "My combined description");
    outerKeyDown.mockClear();
    await user.keyboard("{Escape}");

    expect(outerKeyDown).not.toHaveBeenCalled();
    expect(within(workflows).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(description).toHaveValue("My combined description");

    await user.click(within(workflows).getByRole("button", { name: "Merge cards" }));
    expect(await within(workflows).findByRole("alert")).toHaveTextContent("Resolve the source card attention before merging it.");
    expect(within(workflows).queryByRole("button", { name: "Use latest version" })).not.toBeInTheDocument();
    expect(description).toHaveValue("My combined description");
  });

  it("offers the version affordance for a typed stale-card problem", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      type: "urn:nagare:problem:stale-card",
      detail: "The target card changed.",
    }), { status: 409, headers: { "Content-Type": "application/problem+json" } })));
    renderWorkflows();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Merge another card" }));
    await user.selectOptions(screen.getByLabelText("Card to merge"), source.id);
    await user.click(screen.getByRole("button", { name: "Merge cards" }));

    expect(await screen.findByRole("button", { name: "Use latest version" })).toBeInTheDocument();
    expect(screen.getByText("This card changed. Your workflow draft is still here.")).toBeInTheDocument();
  });
});
