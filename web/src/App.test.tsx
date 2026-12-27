import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Card } from "./types";

const waitingCard: Card = {
  id: "card-1",
  title: "Choose release window",
  lane: "Milestone 1",
  status: "releasing",
  rank: 10,
  version: 2,
  attention: { question: "Can this ship on Friday?", blocking: true, requestedBy: "agent" },
  statusSince: "2026-12-26T12:00:00Z",
  updatedAt: "2026-12-27T11:50:00Z",
};

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

describe("Nagare board handoff", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens an attention request and resolves it with the current card version", async () => {
    let resolved = false;
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path.endsWith("/board")) return json({ cards: [resolved ? { ...waitingCard, version: 3, attention: null, lastAnswer: "Yes, ship Friday." } : waitingCard] });
      if (path.endsWith("/attention/resolve")) {
        resolved = true;
        return json({ ...waitingCard, version: 3, attention: null, lastAnswer: "Yes, ship Friday." });
      }
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("button", { name: "Open Choose release window" }));
    expect(screen.getByRole("complementary", { name: "Card details: Choose release window" })).toBeInTheDocument();
    expect(screen.getByText("Can this ship on Friday?")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Your answer"), "Yes, ship Friday.");
    await user.click(screen.getByRole("button", { name: "Answer and resolve" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/v1/projects/aleph/cards/card-1/attention/resolve",
      expect.objectContaining({ body: JSON.stringify({ answer: "Yes, ship Friday.", expectedVersion: 2 }) }),
    ));
    expect(await screen.findByText("Latest answer")).toBeInTheDocument();

    await user.click(screen.getByLabelText("Owner details"));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByLabelText("Owner token")).toBeInTheDocument();
    expect(screen.queryByText("Choose release window")).not.toBeInTheDocument();
  });

  it("validates a credential before revealing workspace data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ detail: "Owner token is invalid" }, 401)));
    const user = userEvent.setup();
    render(<App />);

    await user.type(screen.getByLabelText("Owner token"), "wrong-token");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Owner token is invalid");
    expect(screen.getByLabelText("Owner token")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Nagare navigation" })).not.toBeInTheDocument();
  });
});
