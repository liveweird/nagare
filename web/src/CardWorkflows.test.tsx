import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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

function renderWorkflows() {
  const api = new NagareApi("owner-secret");
  const onUpdated = vi.fn();
  const onBoardChanged = vi.fn();
  const onError = vi.fn();
  const workflow = (card: Card) => (
    <CardWorkflows api={api} project="aleph" card={card} board={{ cards: [card, source] }}
      onUpdated={onUpdated} onBoardChanged={onBoardChanged} onError={onError} />
  );
  const view = render(workflow(target));
  return { updateTarget: (card: Card) => view.rerender(workflow(card)), onUpdated, onBoardChanged, onError };
}

describe("CardWorkflows", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("keeps a merge draft when the modal is dismissed or the source requires attention", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      type: "urn:nagare:problem:source-attention",
      detail: "Resolve the source card attention before merging it.",
    }), { status: 409, headers: { "Content-Type": "application/problem+json" } }));
    vi.stubGlobal("fetch", fetch);
    const { onUpdated, onError } = renderWorkflows();
    const user = userEvent.setup();

    const trigger = screen.getByRole("button", { name: "Merge another card" });
    await user.click(trigger);
    const dialog = within(screen.getByRole("dialog", { name: "Merge cards" }));
    await user.selectOptions(dialog.getByLabelText("Card to merge"), source.id);
    await user.type(dialog.getByLabelText("Replacement description (optional)"), "My combined description");
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Merge cards" })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();

    await user.click(trigger);
    const reopened = within(screen.getByRole("dialog", { name: "Merge cards" }));
    const description = reopened.getByLabelText("Replacement description (optional)");
    expect(reopened.getByLabelText("Card to merge")).toHaveValue(source.id);
    expect(reopened.getByText("Source card", { selector: "strong" })).toBeVisible();
    expect(reopened.getByText("Target card", { selector: "strong" })).toBeVisible();
    expect(description).toHaveValue("My combined description");
    await user.click(reopened.getByRole("button", { name: "Merge cards" }));
    expect(await reopened.findByRole("alert")).toHaveTextContent("Resolve the source card attention before merging it.");
    expect(reopened.queryByRole("button", { name: "Use latest version" })).not.toBeInTheDocument();
    expect(reopened.getByLabelText("Card to merge")).toHaveValue(source.id);
    expect(description).toHaveValue("My combined description");
    expect(onUpdated).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("requires a review of the latest version before retrying a stale merge", async () => {
    const merged = { ...target, version: 5 };
    const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      type: "urn:nagare:problem:stale-card",
      detail: "The target card changed.",
    }), { status: 409, headers: { "Content-Type": "application/problem+json" } }))
      .mockResolvedValueOnce(Response.json({ card: merged, source }));
    vi.stubGlobal("fetch", fetch);
    const { updateTarget, onUpdated, onBoardChanged } = renderWorkflows();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Merge another card" }));
    const dialog = within(screen.getByRole("dialog", { name: "Merge cards" }));
    const submit = dialog.getByRole("button", { name: "Merge cards" });
    const description = dialog.getByLabelText("Replacement description (optional)");
    await user.selectOptions(dialog.getByLabelText("Card to merge"), source.id);
    await user.type(description, "A kept draft");
    await user.click(submit);

    expect(await dialog.findByRole("alert")).toHaveTextContent("Review the current details before confirming.");
    expect(onBoardChanged).toHaveBeenCalledOnce();
    updateTarget({ ...target, version: 4 });
    expect(submit).toHaveAttribute("aria-disabled", "true");
    await user.click(submit);
    expect(fetch).toHaveBeenCalledOnce();
    await user.click(dialog.getByRole("button", { name: "Use latest version" }));
    expect(description).toHaveValue("A kept draft");
    await user.click(submit);

    expect(fetch).toHaveBeenLastCalledWith("/api/v1/projects/aleph/cards/target/merge", expect.objectContaining({
      body: JSON.stringify({ expectedVersion: 4, sourceCardId: source.id, sourceExpectedVersion: source.version, description: "A kept draft" }),
    }));
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(merged));
    expect(screen.queryByRole("dialog", { name: "Merge cards" })).not.toBeInTheDocument();
  });
});
