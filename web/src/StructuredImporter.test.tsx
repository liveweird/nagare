import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NagareApi } from "./api";
import { StructuredImporter } from "./StructuredImporter";

describe("StructuredImporter", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("previews JSON and flattens nested checklist items before confirmation", async () => {
    const fetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ requestId: "receipt", cardIds: ["one"] }), { status: 201 }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<StructuredImporter api={new NagareApi("owner")} project="aleph" onImported={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Or paste JSON with a cards array"), { target: { value: JSON.stringify({ cards: [{ ref: "a", title: "Prepare", status: "ready", checklist: [{ text: "Main", children: [{ text: "Child", checked: true }] }] }] }) } });
    await user.click(screen.getByRole("button", { name: "Preview JSON" }));
    expect(screen.getByRole("list", { name: "JSON import candidates" })).toHaveTextContent("Prepare");
    expect(screen.getByRole("list", { name: "JSON import candidates" })).toHaveTextContent("Ready");
    expect(fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Import 1 card" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/imports/structured", expect.objectContaining({ method: "POST" })));
    const input = JSON.parse((fetch.mock.calls[0][1] as RequestInit).body as string);
    expect(input.cards[0].checklist).toEqual([{ text: "Main", depth: 0 }, { text: "Child", checked: true, depth: 1 }]);
  });

  it("rejects duplicate refs in the local preview", async () => {
    const user = userEvent.setup();
    render(<StructuredImporter api={new NagareApi("owner")} project="aleph" onImported={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Or paste JSON with a cards array"), { target: { value: JSON.stringify({ cards: [{ ref: "a", title: "One" }, { ref: "a", title: "Two" }] }) } });
    await user.click(screen.getByRole("button", { name: "Preview JSON" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Duplicate ref: a");
  });
});
