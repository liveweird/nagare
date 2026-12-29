import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NagareApi } from "./api";
import { CardDependencies } from "./CardDependencies";
import type { Card } from "./types";

const card: Card = { id: "task", title: "Task", lane: "General", status: "ready", rank: 1, version: 3, description: "", tags: [], attention: null, commentCount: 0,
  parent: null, children: [], prerequisites: [], dependents: [], checklist: [] };
const parent: Card = { ...card, id: "parent", title: "Parent", version: 7, rank: 2 };
const child: Card = { ...card, id: "child", title: "Child", version: 9, rank: 3 };

describe("CardDependencies", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("sets a parent and links a subtask through the child's current version", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...card, version: 4 }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    const updated = vi.fn();
    const refresh = vi.fn();
    render(<CardDependencies api={new NagareApi("owner")} project="aleph" card={card} board={{ cards: [card, parent, child] }} archived={false} onUpdated={updated} onBoardChanged={refresh} />);

    const trigger = screen.getByRole("button", { name: "Link card" });
    expect(screen.queryByLabelText("Related card")).not.toBeInTheDocument();
    await user.click(trigger);
    await user.click(screen.getByRole("radio", { name: "Parent" }));
    await user.selectOptions(screen.getByLabelText("Related card"), parent.id);
    await user.click(screen.getByRole("button", { name: "Set parent" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/task/relationships", expect.objectContaining({ body: JSON.stringify({ expectedVersion: 3, action: "set_parent", relatedCardId: "parent" }) })));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.click(screen.getByRole("radio", { name: "Subtask" }));
    await user.selectOptions(screen.getByLabelText("Related card"), child.id);
    await user.click(screen.getByRole("button", { name: "Add subtask" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/child/relationships", expect.objectContaining({ body: JSON.stringify({ expectedVersion: 9, action: "set_parent", relatedCardId: "task" }) })));
    expect(updated).toHaveBeenCalledTimes(2);
  });

  it("adds a trimmed checklist item with the selected card version", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...card, version: 4, checklist: [{ id: "1", text: "Review", checked: false }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<CardDependencies api={new NagareApi("owner")} project="aleph" card={card} board={{ cards: [card] }} archived={false} onUpdated={vi.fn()} onBoardChanged={vi.fn()} />);

    await user.type(screen.getByLabelText("Add checklist item"), "  Review  ");
    await user.click(screen.getByRole("button", { name: "Add item" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/task/checklist", expect.objectContaining({ body: JSON.stringify({ expectedVersion: 3, action: "add", text: "Review" }) })));
  });

  it("shows advisory prerequisites without blocking and updates their mode", async () => {
    const advisory: Card = { ...card, prerequisites: [{ id: "parent", title: "Parent", status: "ready", archived: false, blocking: false }], checklist: [{ id: "note", text: "Follow up", checked: false, depth: 2 }] };
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ...advisory, version: 4 }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<CardDependencies api={new NagareApi("owner")} project="aleph" card={advisory} board={{ cards: [advisory, parent] }} archived={false} onUpdated={vi.fn()} onBoardChanged={vi.fn()} />);

    expect(screen.queryByText(/Waiting on/)).not.toBeInTheDocument();
    expect(screen.getByText("Advisory")).toBeInTheDocument();
    expect(screen.getByText("Follow up").closest("li")).toHaveStyle({ paddingInlineStart: "24px" });
    await user.click(screen.getByRole("button", { name: "Make Parent blocking" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/task/relationships", expect.objectContaining({ body: JSON.stringify({ expectedVersion: 3, action: "add_prerequisite", relatedCardId: "parent", blocking: true }) })));
  });
});
