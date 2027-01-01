import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { mergeLocalCard } from "./boardSnapshot";
import type { Card } from "./types";

const waitingCard: Card = {
  id: "card-1",
  title: "Choose release window",
  lane: "Milestone 1",
  status: "releasing",
  rank: 10,
  version: 2,
  description: "Coordinate the release with the owner.",
  tags: ["release"],
  attention: { question: "Can this ship on Friday?", blocking: true, requestedBy: "agent" },
  statusSince: "2026-12-26T12:00:00Z",
  updatedAt: "2026-12-27T11:50:00Z",
  commentCount: 0,
};

const readyCard: Card = {
  ...waitingCard,
  id: "card-ready",
  title: "Check the crowded board",
  status: "ready",
  version: 4,
};

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

describe("Nagare board handoff", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
    window.localStorage.removeItem("nagare.browser-proof");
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

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("link", { name: "Open Choose release window" }));
    expect(screen.getByRole("complementary", { name: "Card details: Choose release window" })).toBeInTheDocument();
    expect(screen.getByText("Can this ship on Friday?")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Your answer"), "Yes, ship Friday.");
    await user.click(screen.getByRole("button", { name: "Answer and resolve" }));

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/v1/projects/aleph/cards/card-1/attention/resolve",
      expect.objectContaining({ body: JSON.stringify({ answer: "Yes, ship Friday.", expectedVersion: 2 }) }),
    ));
    expect(await screen.findByText("Latest answer")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Choose release window" })).toHaveFocus();

    await user.click(screen.getByLabelText("Owner details"));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByLabelText("Owner token")).toBeInTheDocument();
    expect(screen.queryByText("Choose release window")).not.toBeInTheDocument();
  });

  it("updates agent activity on the board and in open details at the same card version", async () => {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const now = Date.now();
    const usage = [{ model: "reported-model", inputTokens: 25, outputTokens: 10, cachedInputTokens: 9, cacheWriteInputTokens: null }];
    const agentUsage = [
      { ...usage[0], inputTokens: 40, outputTokens: 20 },
      { model: null, inputTokens: 5, outputTokens: 7, reasoningOutputTokens: 2 },
    ];
    let card: Card = { ...readyCard, status: "in_progress", attention: null, agentRun: {
      client: "codex", state: "active", startedAt: new Date(now - 8 * 60_000).toISOString(),
      updatedAt: new Date(now).toISOString(), expiresAt: new Date(now + 120_000).toISOString(),
      estimateMinutes: { min: 10, max: 20 }, usage: [],
    } };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path.endsWith("/board")) return json({ cards: [card] });
      if (path.endsWith("/comments")) return json({ comments: [], nextBefore: null });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), {
        headers: { "Content-Type": "text/event-stream" },
      });
      return json({ detail: "Unexpected request" }, 500);
    }));
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    const link = await screen.findByRole("link", { name: `Open ${card.title}` });
    const boardCard = within(link.closest("article")!);
    expect(boardCard.getByText("Active")).toBeInTheDocument();
    expect(boardCard.getByText(/~10–20m left/)).toBeInTheDocument();
    await user.click(link);
    const activity = within(screen.getByRole("region", { name: "Agent activity" }));
    expect(activity.getByText("Active")).toBeInTheDocument();
    expect(activity.queryByText("Total tokens")).not.toBeInTheDocument();

    const agentUsageByClient = [
      { ...agentUsage[0], client: "codex" as const },
      { ...agentUsage[1], client: "claude_code" as const },
    ];
    card = { ...card, agentRun: { ...card.agentRun!, state: "finished", usage }, agentUsage, agentUsageByClient };
    await waitFor(() => expect(stream).toBeDefined());
    stream?.enqueue(new TextEncoder().encode("event: board\ndata: {\"project\":\"aleph\"}\n\n"));
    expect(await activity.findByText("reported-model")).toBeInTheDocument();
    const totals = within(activity.getByLabelText("Task token totals"));
    expect(totals.getByText("72")).toBeInTheDocument();
    expect(activity.getByText("Cache read (input)")).toBeInTheDocument();
    expect(activity.getByText("9")).toBeInTheDocument();
    expect(activity.queryByText("Cache write (input)")).not.toBeInTheDocument();
    expect(boardCard.getByText("Run finished")).toBeInTheDocument();
    expect(boardCard.queryByText(/~10–20m left/)).not.toBeInTheDocument();
    await user.selectOptions(activity.getByRole("combobox", { name: "Group tokens by" }), "client");
    expect(within(activity.getByRole("list", { name: "Token breakdown" })).getByText("Claude Code")).toBeInTheDocument();
    const delayedEdit = { ...card, version: card.version + 1, focused: true, agentUsage: [], agentUsageByClient: [] };
    expect(mergeLocalCard({ cards: [card] }, delayedEdit).cards[0]).toMatchObject({
      focused: true, agentUsage, agentUsageByClient,
    });
    stream?.close();
  });

  it("prepares a Feedback to Ready drop and sends the note only when confirmed", async () => {
    window.history.replaceState(null, "", "/boards/aleph");
    let card: Card = { ...readyCard, status: "feedback", attention: null };
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path.endsWith("/board")) return json({ cards: [card] });
      if (path.endsWith("/comments")) return json({ comments: [], nextBefore: null });
      if (path.endsWith("/move")) {
        card = { ...card, status: "ready", version: card.version + 1 };
        return json(card);
      }
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await screen.findByRole("link", { name: `Open ${card.title}` });
    function dropOnReady() {
      const board = within(screen.getByRole("region", { name: "Aleph Kanban board" }));
      const source = board.getByRole("link", { name: `Open ${card.title}` }).closest("[data-board-card]")!;
      const target = board.getByRole("heading", { name: "Ready" }).closest("header")!;
      const dataTransfer = new DataTransfer();
      fireEvent.dragStart(source, { dataTransfer });
      fireEvent.dragOver(target, { dataTransfer });
      expect(target).toHaveAttribute("data-drop-target");
      fireEvent.drop(target, { dataTransfer });
      expect(target).not.toHaveAttribute("data-drop-target");
    }
    dropOnReady();
    const firstView = await screen.findByRole("complementary", { name: `Card details: ${card.title}` });
    await user.click(within(firstView).getByRole("button", { name: "Close card details" }));
    await waitFor(() => expect(firstView).not.toBeInTheDocument());

    dropOnReady();
    const details = await screen.findByRole("complementary", { name: `Card details: ${card.title}` });
    const feedback = await within(details).findByLabelText("Feedback (optional)");
    const moveTrigger = within(details).getByRole("button", { name: "Move card" });
    expect(within(details).getByRole("combobox", { name: "Status" })).toHaveValue("ready");
    expect(feedback).toHaveFocus();
    expect(fetch.mock.calls.some(([input]) => String(input).endsWith("/move"))).toBe(false);

    await user.type(feedback, "Check the empty state.");
    await user.keyboard("{Escape}");
    expect(feedback).not.toBeInTheDocument();
    expect(moveTrigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(within(details).getByLabelText("Feedback (optional)")).toHaveValue("Check the empty state.");
    await user.click(within(details).getByRole("button", { name: "Apply move" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/v1/projects/aleph/cards/card-ready/move",
      expect.objectContaining({ body: JSON.stringify({ status: "ready", expectedVersion: 4, feedback: "Check the empty state." }) }),
    ));
    await waitFor(() => expect(within(details).queryByRole("form", { name: "Move card" })).not.toBeInTheDocument());
  });

  it("validates a credential before revealing workspace data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ detail: "Owner token is invalid" }, 401)));
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "wrong-token");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Owner token is invalid");
    expect(screen.getByLabelText("Owner token")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Nagare navigation" })).not.toBeInTheDocument();
  });

  it("uses native board and task links and restores the selection with browser history", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }, { slug: "beta", name: "Beta" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: [] });
      if (path === "/api/v1/projects/beta/board") return json({ cards: [readyCard] });
      if (path.endsWith("/comments")) return json({ comments: [], nextBefore: null });
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await screen.findByRole("heading", { name: "Aleph" });
    expect(window.location.pathname).toBe("/boards/aleph");

    const projectLink = screen.getByRole("link", { name: "Beta" });
    expect(projectLink).toHaveAttribute("href", "/boards/beta");
    await user.click(projectLink);
    const task = await screen.findByRole("link", { name: `Open ${readyCard.title}` });
    const taskPath = `/boards/beta/cards/${readyCard.id}`;
    expect(task).toHaveAttribute("href", taskPath);
    await user.click(task);
    const details = screen.getByRole("complementary", { name: `Card details: ${readyCard.title}` });
    expect(window.location.pathname).toBe(taskPath);
    await user.click(within(details).getByRole("button", { name: "Copy link" }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}${taskPath}`);

    window.history.back();
    await waitFor(() => expect(details).not.toBeInTheDocument());
    expect(window.location.pathname).toBe("/boards/beta");
    expect(task).toHaveFocus();
    window.history.forward();
    await screen.findByRole("complementary", { name: `Card details: ${readyCard.title}` });
    expect(window.location.pathname).toBe(taskPath);
    expect(fetch.mock.calls.some(([input]) => String(input) === `/api/v1/projects/beta/cards/${readyCard.id}`)).toBe(false);
  });

  it("opens a saved archived card after sign-in and closes it to the current project's archive", async () => {
    const card = { ...readyCard, archivedAt: "2026-12-28T08:00:00Z" };
    const taskPath = `/boards/beta/cards/${card.id}`;
    window.history.replaceState(null, "", taskPath);
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }, { slug: "beta", name: "Beta" }] });
      if (path === `/api/v1/projects/beta/cards/${card.id}`) return json(card);
      if (path.endsWith("/board")) return json({ cards: [] });
      if (path.endsWith("/archive")) return json({ cards: [card] });
      if (path.endsWith("/comments")) return json({ comments: [], nextBefore: null });
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    const details = await screen.findByRole("complementary", { name: `Card details: ${card.title}` });
    expect(window.location.pathname).toBe(taskPath);
    expect(within(details).getByRole("button", { name: "Restore card" })).toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Edit details" })).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(`/api/v1/projects/beta/cards/${card.id}`, expect.anything());
    expect(fetch.mock.calls.some(([input]) => String(input) === "/api/v1/projects/aleph/board")).toBe(false);

    await user.click(within(details).getByRole("button", { name: "Close card details" }));
    expect(window.location.pathname).toBe("/boards/beta/archive");
    expect(screen.getByRole("heading", { name: "Archived cards" })).toBeInTheDocument();
  });

  it("keeps a saved archived card open when an older archive request finishes", async () => {
    const archived = { ...readyCard, archivedAt: "2026-12-28T08:00:00Z", version: readyCard.version + 1 };
    const taskPath = `/boards/aleph/cards/${archived.id}`;
    window.history.replaceState(null, "", "/boards/aleph/archive");
    let finishOlderArchive: (() => void) | undefined;
    let archiveReads = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }, { slug: "beta", name: "Beta" }] });
      if (path === `/api/v1/projects/aleph/cards/${archived.id}`) return json(archived);
      if (path === "/api/v1/projects/aleph/archive") {
        archiveReads++;
        if (archiveReads === 1) return new Promise<Response>((resolve) => {
          finishOlderArchive = () => resolve(json({ cards: [] }));
        });
        return json({ cards: [archived] });
      }
      if (path.endsWith("/board")) return json({ cards: [] });
      if (path.endsWith("/comments")) return json({ comments: [], nextBefore: null });
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await waitFor(() => expect(finishOlderArchive).toBeDefined());

    try {
      await user.click(screen.getByRole("link", { name: "Beta" }));
      await screen.findByRole("heading", { name: "Beta" });
      window.history.pushState(null, "", taskPath);
      fireEvent(window, new PopStateEvent("popstate"));
      await screen.findByRole("complementary", { name: `Card details: ${archived.title}` });
    } finally { finishOlderArchive?.(); }

    await waitFor(() => expect(archiveReads).toBe(2));
    expect(screen.getByRole("complementary", { name: `Card details: ${archived.title}` })).toBeInTheDocument();
    expect(window.location.pathname).toBe(taskPath);
  });

  it("redeems a local sign-in link once, restores the session, and confirms sign-out with the gateway", async () => {
    const ticket = "b".repeat(64);
    window.history.replaceState(null, "", `/#nagare-ticket=${ticket}`);
    const sessionPath = "/api/v1/browser-session";
    let active = false;
    let failSignOut = true;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      switch (String(input)) {
        case sessionPath:
          if (init?.method === "POST") {
            expect(window.location.hash).toBe("");
            active = true;
          } else if (init?.method === "DELETE") {
            if (failSignOut) return json({ detail: "Test sign-out failure" }, 503);
            active = false;
            return new Response(null, { status: 204 });
          }
          return new Response(null, { status: active ? 204 : 401 });
        case "/api/v1/projects":
          return active ? json({ projects: [] }) : json({ detail: "Unauthorized" }, 401);
        case "/api/v1/events":
          return new Response("event: ready\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } });
        default:
          return json({ detail: "Unexpected request" }, 500);
      }
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();

    const first = render(<StrictMode><App /></StrictMode>);
    await screen.findByRole("navigation", { name: "Nagare navigation" });
    const proof = window.localStorage.getItem("nagare.browser-proof");
    expect(proof).toMatch(/^[a-f0-9]{64}$/);
    const browserRequest = { credentials: "same-origin", headers: { "X-Nagare-Browser": proof } };
    expect(fetch.mock.calls.filter(([input]) => String(input) === sessionPath)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledWith(sessionPath, expect.objectContaining({
      ...browserRequest,
      method: "POST",
      body: JSON.stringify({ ticket }),
      headers: { ...browserRequest.headers, "Content-Type": "application/json" },
    }));
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects", expect.objectContaining(browserRequest));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/events", expect.objectContaining({
      ...browserRequest, headers: { ...browserRequest.headers, Accept: "text/event-stream" },
    })));
    first.unmount();

    render(<App />);
    await screen.findByRole("navigation", { name: "Nagare navigation" });
    expect(fetch).toHaveBeenCalledWith(sessionPath, expect.objectContaining({ ...browserRequest, method: "GET" }));
    expect(screen.queryByLabelText("Owner token")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Owner details"));
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not disconnect");
    expect(screen.getByRole("navigation", { name: "Nagare navigation" })).toBeInTheDocument();

    failSignOut = false;
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByLabelText("Owner token")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(sessionPath, expect.objectContaining({ ...browserRequest, method: "DELETE" }));
  });

  it("clears an expired sign-in link and offers a fresh launch without exposing the workspace", async () => {
    window.history.replaceState(null, "", `/#nagare-ticket=${"c".repeat(64)}`);
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Run make open again");
    expect(window.location.hash).toBe("");
    expect(screen.getByLabelText("Owner token")).toBeInTheDocument();
    expect(fetch.mock.calls.map(([input]) => input)).toEqual(["/api/v1/browser-session"]);
  });

  it("clears the ticket while a sign-in tab waits its turn to read or create the shared proof", async () => {
    window.history.replaceState(null, "", `/#nagare-ticket=${"e".repeat(64)}`);
    let releaseLock = () => {};
    const queued = new Promise<void>((resolve) => { releaseLock = resolve; });
    const request = vi.fn(async (_name: string, connect: () => Promise<unknown>) => {
      await queued;
      return connect();
    });
    const existing = Object.getOwnPropertyDescriptor(navigator, "locks");
    Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
    try {
      const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
      vi.stubGlobal("fetch", fetch);
      render(<App />);

      expect(request).toHaveBeenCalledOnce();
      expect(window.location.hash).toBe("");
      expect(window.localStorage.getItem("nagare.browser-proof")).toBeNull();
      expect(fetch).not.toHaveBeenCalled();

      const earlierTabProof = "f".repeat(64);
      window.localStorage.setItem("nagare.browser-proof", earlierTabProof);
      releaseLock();
      await screen.findByRole("alert");
      expect(fetch).toHaveBeenCalledWith("/api/v1/browser-session", expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "X-Nagare-Browser": earlierTabProof }),
      }));
    } finally {
      if (existing) Object.defineProperty(navigator, "locks", existing);
      else Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("keeps manual sign-in available when browser site data is blocked", async () => {
    window.history.replaceState(null, "", `/#nagare-ticket=${"d".repeat(64)}`);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Storage is unavailable", "SecurityError");
    });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Allow browser site data");
    expect(window.location.hash).toBe("");
    expect(screen.getByLabelText("Owner token")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("updates a background attention count and loads its cards when Needs you opens", async () => {
    const encoder = new TextEncoder();
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let betaChanged = false;
    const betaCard: Card = {
      ...waitingCard,
      id: "beta-card",
      title: "Answer the background question",
      attention: { question: "Can this ship?", blocking: false, requestedBy: "agent" },
    };
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }, { slug: "beta", name: "Beta" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: [] });
      if (path === "/api/v1/projects/beta/board") return json({ cards: betaChanged ? [betaCard] : [] });
      if (path === "/api/v1/projects/beta/overview") return json({ attentionCount: betaChanged ? 1 : 0 });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await screen.findByRole("heading", { name: "Aleph" });
    await waitFor(() => expect(stream).toBeDefined());
    stream?.enqueue(encoder.encode("event: ready\ndata: {}\n\n"));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/beta/overview", expect.objectContaining({ priority: "low" })));
    expect(fetch.mock.calls.filter(([input]) => String(input) === "/api/v1/events")).toHaveLength(1);

    betaChanged = true;
    stream?.enqueue(encoder.encode("event: board\ndata: {\"project\":\"beta\"}\n\n"));
    const needs = await screen.findByRole("button", { name: "Needs you, 1 open requests" });
    expect(screen.getByRole("heading", { name: "Aleph" })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith("/api/v1/projects/beta/board", expect.anything());
    await user.click(needs);
    expect(await screen.findByText("Can this ship?")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/beta/board", expect.anything());
    stream?.close();
    cleanup();
  });

  it("reads projects again when a create completes during an older project-list request", async () => {
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let finishOlderRead: (() => void) | undefined;
    let holdNextRead = false;
    const aleph = { slug: "aleph", name: "Aleph" };
    const beta = { slug: "beta", name: "Beta" };
    let projects = [aleph];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/projects" && init?.method === "POST") {
        projects = [aleph, beta];
        return json(beta, 201);
      }
      if (path === "/api/v1/projects") {
        if (holdNextRead) {
          holdNextRead = false;
          const older = projects;
          return new Promise<Response>((resolve) => { finishOlderRead = () => resolve(json({ projects: older })); });
        }
        return json({ projects });
      }
      if (path.endsWith("/board")) return json({ cards: [] });
      if (path.endsWith("/overview")) return json({ attentionCount: 0 });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), {
        status: 200, headers: { "Content-Type": "text/event-stream" },
      });
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await screen.findByRole("heading", { name: "Aleph" });
    await waitFor(() => expect(stream).toBeDefined());
    holdNextRead = true;
    stream?.enqueue(new TextEncoder().encode("event: ready\ndata: {}\n\n"));
    await waitFor(() => expect(finishOlderRead).toBeDefined());

    try {
      await user.click(screen.getByRole("button", { name: "New project" }));
      fireEvent.change(screen.getByLabelText("Name", { exact: true }), { target: { value: "Beta" } });
      await user.click(screen.getByRole("button", { name: "Create" }));
      await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects", expect.objectContaining({ method: "POST" })));
    } finally { finishOlderRead?.(); }

    expect(await screen.findByRole("heading", { name: "Beta" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/boards/beta");
    stream?.close();
  });

  it("renders card descriptions as Markdown and opens the source for editing", async () => {
    const description = "## Release plan\n\nCheck the **build**.\nNotify the owner.\n\n- [x] Run `npm test`\n\n[Release docs](https://example.com/release)\n\n<em>Literal HTML</em>";
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path.endsWith("/board")) return json({ cards: [{ ...waitingCard, description }] });
      if (path.endsWith("/comments")) return json({ comments: [], nextBefore: null });
      return json({ detail: "Unexpected request" }, 500);
    }));
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("link", { name: "Open Choose release window" }));
    const details = within(screen.getByRole("complementary", { name: "Card details: Choose release window" }));

    expect(details.getByRole("heading", { name: "Release plan" })).toBeInTheDocument();
    expect(details.getByText("build", { selector: "strong" }).parentElement?.querySelector("br")).toBeInTheDocument();
    expect(details.getByText("npm test", { selector: "code" })).toBeInTheDocument();
    expect(details.getByRole("checkbox", { checked: true })).toBeDisabled();
    expect(details.getByRole("link", { name: "Release docs" })).toHaveAttribute("href", "https://example.com/release");
    expect(details.getByText("<em>Literal HTML</em>")).toBeInTheDocument();

    await user.click(details.getByRole("button", { name: "Edit details" }));
    expect(details.getByLabelText("Description", { exact: true })).toHaveValue(description);
  });

  it("preserves a dirty details draft and reloads after a live conflict", async () => {
    const encoder = new TextEncoder();
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let currentCard = waitingCard;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: [currentCard] });
      if (path === "/api/v1/projects/aleph/cards/card-1") return json(currentCard);
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
      if (path.endsWith("/details")) return json({ detail: "The card changed since it was read" }, 409);
      return json({ detail: `Unexpected request: ${path} ${init?.method ?? "GET"}` }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("link", { name: "Open Choose release window" }));
    const details = screen.getByRole("complementary", { name: "Card details: Choose release window" });
    await user.click(within(details).getByRole("button", { name: "Edit details" }));
    const description = within(details).getByLabelText("Description", { exact: true });
    expect(within(details).getByLabelText("Tags, one per line", { exact: true })).toHaveValue("release");
    await user.clear(description);
    await user.type(description, "My unsaved release plan");
    await user.keyboard("{Escape}");
    expect(details).toBeInTheDocument();
    expect(description).toHaveValue("My unsaved release plan");
    expect(within(details).getByRole("button", { name: "Cancel" })).toHaveFocus();

    currentCard = { ...waitingCard, version: 3, description: "Updated by another session.", tags: ["release", "owner"] };
    stream?.enqueue(encoder.encode("event: board\ndata: {\"project\":\"aleph\"}\n\n"));
    expect(await within(details).findByText("This card changed while you were editing.")).toBeInTheDocument();
    expect(description).toHaveValue("My unsaved release plan");

    await user.click(within(details).getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/v1/projects/aleph/cards/card-1/details",
      expect.objectContaining({
        body: JSON.stringify({ title: "Choose release window", lane: "Milestone 1", description: "My unsaved release plan", tags: ["release"], expectedVersion: 2 }),
      }),
    ));
    expect(description).toHaveValue("My unsaved release plan");

    await user.click(within(details).getByRole("button", { name: "Reload latest" }));
    await waitFor(() => expect(description).toHaveValue("Updated by another session."));
    expect(within(details).getByLabelText("Tags, one per line", { exact: true })).toHaveValue("release\nowner");
    expect(within(details).queryByText("This card changed while you were editing.")).not.toBeInTheDocument();
    stream?.close();
  });

  it("keeps a newly selected card isolated from an earlier details save", async () => {
    let finishSave: (() => void) | undefined;
    const otherCard: Card = { ...waitingCard, id: "card-2", title: "Prepare the next release", version: 1, description: "Second card.", tags: [] };
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path.endsWith("/board")) return json({ cards: [waitingCard, otherCard] });
      if (path.endsWith("/card-1/details")) {
        await new Promise<void>((resolve) => { finishSave = resolve; });
        return json({ ...waitingCard, version: 3, description: "Saved first card." });
      }
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("link", { name: "Open Choose release window" }));
    let details = screen.getByRole("complementary", { name: "Card details: Choose release window" });
    await user.click(within(details).getByRole("button", { name: "Edit details" }));
    await user.clear(within(details).getByLabelText("Description", { exact: true }));
    await user.type(within(details).getByLabelText("Description", { exact: true }), "Saved first card.");
    await user.click(within(details).getByRole("button", { name: "Save details" }));
    await waitFor(() => expect(finishSave).toBeDefined());

    await user.click(screen.getByRole("link", { name: "Open Prepare the next release" }));
    details = screen.getByRole("complementary", { name: "Card details: Prepare the next release" });
    expect(within(details).getByText("Second card.")).toBeInTheDocument();
    finishSave?.();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      "/api/v1/projects/aleph/cards/card-1/details",
      expect.anything(),
    ));
    expect(screen.getByRole("complementary", { name: "Card details: Prepare the next release" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Card details: Choose release window" })).not.toBeInTheDocument();
  });

  it("keeps keyboard focus through a move and returns it to the card when details close", async () => {
    let finishMove: (() => void) | undefined;
    let currentCard = readyCard;
    const movedCard = { ...readyCard, status: "in_progress" as const, version: 5 };
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path.endsWith("/board")) return json({ cards: [currentCard] });
      if (path.endsWith("/move")) {
        await new Promise<void>((resolve) => { finishMove = resolve; });
        currentCard = movedCard;
        return json(movedCard);
      }
      return json({ detail: "Unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    const cardTrigger = await screen.findByRole("link", { name: "Open Check the crowded board" });
    await user.click(cardTrigger);
    const details = screen.getByRole("complementary", { name: "Card details: Check the crowded board" });
    const moveTrigger = within(details).getByRole("button", { name: "Move card" });
    expect(within(details).queryByRole("heading", { name: "Position" })).not.toBeInTheDocument();
    expect(within(details).queryByRole("form", { name: "Move card" })).not.toBeInTheDocument();
    moveTrigger.focus();
    await user.keyboard("{Enter}");
    const moveForm = within(details).getByRole("form", { name: "Move card" });
    const status = within(moveForm).getByRole("combobox", { name: "Status" });
    expect(status).toHaveFocus();
    await user.selectOptions(status, "in_progress");
    const moveButton = within(moveForm).getByRole("button", { name: "Apply move" });
    moveButton.focus();
    await user.keyboard("{Enter}");

    expect(moveButton).toHaveAttribute("aria-disabled", "true");
    expect(moveButton).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(fetch.mock.calls.filter(([input]) => String(input).endsWith("/move"))).toHaveLength(1);
    finishMove?.();
    await waitFor(() => expect(moveForm).not.toBeInTheDocument());
    expect(moveTrigger).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Card details: Check the crowded board" })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("link", { name: "Open Check the crowded board" })).toHaveFocus());
  });

  it("keeps a comment draft through paging and reuses its request ID after a network failure", async () => {
    const latest = { id: "comment-2", body: "Latest note", author: "agent" as const, createdAt: "2026-12-28T06:00:00Z" };
    const older = { id: "comment-1", body: "Older note", author: "owner" as const, createdAt: "2026-12-27T06:00:00Z" };
    const submitted = { id: "comment-3", body: "<b>Plain</b>\nSecond line", author: "owner" as const, createdAt: "2026-12-28T07:00:00Z" };
    let postAttempts = 0;
    let olderAttempts = 0;
    let finishRetry: (() => void) | undefined;
    let currentCard = { ...readyCard, commentCount: 2 };
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: [currentCard] });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      if (path.endsWith("/comments?before=comment-1")) {
        olderAttempts += 1;
        return olderAttempts === 1
          ? json({ detail: "Could not load older comments" }, 503)
          : json({ comments: [older], nextBefore: null });
      }
      if (path.endsWith("/comments") && init?.method === "POST") {
        postAttempts += 1;
        if (postAttempts === 1) return json({ detail: "Gateway timed out" }, 503);
        await new Promise<void>((resolve) => { finishRetry = resolve; });
        currentCard = { ...currentCard, commentCount: 3, updatedAt: submitted.createdAt };
        return json({ comment: submitted, card: currentCard });
      }
      if (path.endsWith("/comments")) return json({ comments: postAttempts > 1 ? [submitted, latest] : [latest], nextBefore: "comment-1" });
      return json({ detail: `Unexpected request: ${path}` }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const randomUUID = vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("link", { name: "Open Check the crowded board" }));
    const details = screen.getByRole("complementary", { name: "Card details: Check the crowded board" });
    expect(await within(details).findByText("Latest note")).toBeInTheDocument();
    const draft = within(details).getByLabelText("Comment", { exact: true });
    await user.type(draft, "<b>Plain</b>{enter}Second line");
    await user.keyboard("{Escape}");
    expect(draft).toHaveFocus();
    expect(draft).toHaveValue("<b>Plain</b>\nSecond line");
    await user.click(within(details).getByRole("button", { name: "Older comments" }));
    expect(await within(details).findByRole("alert")).toHaveTextContent("Could not load older comments");
    expect(within(details).getByText("Latest note")).toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Latest comments" })).not.toBeInTheDocument();
    await user.click(within(details).getByRole("button", { name: "Older comments" }));
    expect(await within(details).findByText("Older note")).toBeInTheDocument();
    expect(draft).toHaveValue("<b>Plain</b>\nSecond line");
    await user.click(within(details).getByRole("button", { name: "Latest comments" }));
    expect(await within(details).findByText("Latest note")).toBeInTheDocument();

    await user.click(within(details).getByRole("button", { name: "Add comment" }));
    expect(await within(details).findByRole("alert")).toHaveTextContent("Gateway timed out");
    expect(draft).toHaveValue("<b>Plain</b>\nSecond line");
    await user.click(within(details).getByRole("button", { name: "Add comment" }));
    await waitFor(() => expect(finishRetry).toBeDefined());
    await user.type(draft, " (next draft)");
    finishRetry?.();

    expect(await within(details).findByText((_, element) => element?.tagName === "P" && element.textContent === submitted.body)).toBeInTheDocument();
    expect(draft).toHaveValue("<b>Plain</b>\nSecond line (next draft)");
    expect(randomUUID).toHaveBeenCalledTimes(1);
    const posts = fetch.mock.calls.filter(([input, init]) => String(input).endsWith("/comments") && init?.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ body: submitted.body, requestId: "00000000-0000-4000-8000-000000000001" }),
      JSON.stringify({ body: submitted.body, requestId: "00000000-0000-4000-8000-000000000001" }),
    ]);
    expect(within(details).getByRole("heading", { name: "Comments 3" })).toBeInTheDocument();
  });

  it("archives a completed card and restores it from read-only archived details", async () => {
    const doneCard: Card = {
      ...readyCard,
      id: "card-done",
      title: "Published release notes",
      status: "done",
      version: 7,
      attention: null,
      lastAnswer: "Ship with the migration note.",
      description: "Release notes and migration details.",
      archivedAt: null,
      commentCount: 1,
    };
    const archivedCard = { ...doneCard, version: 8, archivedAt: "2026-12-28T08:00:00Z" };
    const restoredCard = { ...doneCard, version: 9, archivedAt: null };
    const archivedComment = { id: "comment-archive", body: "History stays readable.", author: "agent", createdAt: "2026-12-28T07:30:00Z" };
    let active = true;
    let archived = false;
    let activeCard = doneCard;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: active ? [activeCard] : [] });
      if (path === "/api/v1/projects/aleph/archive") return json({ cards: archived ? [archivedCard] : [] });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      if (path.endsWith("/comments")) return json({ comments: [archivedComment], nextBefore: null });
      if (path.endsWith("/archive") && init?.method === "POST") {
        active = false;
        archived = true;
        return json(archivedCard);
      }
      if (path.endsWith("/restore") && init?.method === "POST") {
        active = true;
        archived = false;
        activeCard = restoredCard;
        return json(restoredCard);
      }
      return json({ detail: `Unexpected request: ${path}` }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByRole("button", { name: "Show 1 cards in Done, Milestone 1" }));
    await user.click(await screen.findByRole("link", { name: "Open Published release notes" }));
    let details = screen.getByRole("complementary", { name: "Card details: Published release notes" });
    const archiveAction = within(details).getByRole("button", { name: "Archive card" });
    expect(within(details).queryByRole("button", { name: "Request attention" })).not.toBeInTheDocument();
    const commentDraft = within(details).getByLabelText("Comment", { exact: true });
    await user.type(commentDraft, "Unsent draft");
    expect(archiveAction).toHaveAttribute("aria-disabled", "true");
    await user.clear(commentDraft);
    await user.click(within(details).getByRole("button", { name: "Move card" }));
    const positionStatus = within(details).getByRole("combobox", { name: /^Status$/ });
    await user.selectOptions(positionStatus, "ready");
    expect(archiveAction).toHaveAttribute("aria-disabled", "true");
    await user.selectOptions(positionStatus, "done");
    await user.click(archiveAction);
    const archiveDialog = screen.getByRole("dialog", { name: "Archive card" });
    expect(within(archiveDialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(fetch.mock.calls.some(([input]) => String(input).endsWith("/card-done/archive"))).toBe(false);
    await user.click(within(archiveDialog).getByRole("button", { name: "Confirm archive" }));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Card details: Published release notes" })).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Aleph Kanban board" })).toHaveFocus();
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/card-done/archive", expect.objectContaining({
      body: JSON.stringify({ expectedVersion: 7 }),
    }));

    await user.click(screen.getByText("More", { exact: true }));
    await user.click(screen.getByRole("link", { name: "Archive" }));
    expect(await screen.findByRole("heading", { name: "Archived cards" })).toBeInTheDocument();
    await user.click(await screen.findByRole("link", { name: "Open archived Published release notes" }));
    details = screen.getByRole("complementary", { name: "Card details: Published release notes" });
    expect(within(details).getByText("Release notes and migration details.")).toBeInTheDocument();
    expect(within(details).getByText("Latest answer")).toBeInTheDocument();
    expect(await within(details).findByText("History stays readable.")).toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Edit details" })).not.toBeInTheDocument();
    expect(within(details).queryByLabelText("Comment", { exact: true })).not.toBeInTheDocument();
    expect(within(details).queryByRole("heading", { name: "Position" })).not.toBeInTheDocument();

    await user.click(within(details).getByRole("button", { name: "Restore card" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Open archived Published release notes" })).not.toBeInTheDocument());
    expect(document.activeElement).toHaveClass("archive-main");
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/cards/card-done/restore", expect.objectContaining({
      body: JSON.stringify({ expectedVersion: 8 }),
    }));
    await user.click(screen.getByRole("link", { name: "Back to board" }));
    expect(await screen.findByRole("button", { name: "Show 1 cards in Done, Milestone 1" })).toBeInTheDocument();
  });

  it("discards a stale Markdown preview and retries the same import receipt", async () => {
    const oldSource = "- [ ] Old task";
    const newSource = "- [ ] <b>New task</b>";
    const importedCard = { ...readyCard, id: "imported-card", title: "<b>New task</b>", attention: null };
    let finishOldPreview: ((response: Response) => void) | undefined;
    let importAttempts = 0;
    let imported = false;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: imported ? [importedCard] : [] });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      if (path.endsWith("/imports/markdown/preview")) {
        const body = JSON.parse(String(init?.body)) as { source: string };
        if (body.source === oldSource) return new Promise<Response>((resolve) => { finishOldPreview = resolve; });
        return json({
          candidates: [{ line: 1, title: "<b>New task</b>", lane: "Imported" }],
          skipped: [{ line: 2, reason: "already-active" }],
        });
      }
      if (path.endsWith("/imports/markdown")) {
        importAttempts += 1;
        if (importAttempts === 1) return json({ detail: "Gateway timed out" }, 503);
        imported = true;
        return json({ requestId: "10000000-0000-4000-8000-000000000001", cardIds: ["imported-card"] }, 201);
      }
      return json({ detail: `Unexpected request: ${path}` }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const randomUUID = vi.spyOn(crypto, "randomUUID").mockReturnValue("10000000-0000-4000-8000-000000000001");
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    const options = await screen.findByText("More", { exact: true });
    await user.click(options);
    await user.click(screen.getByRole("button", { name: "Import Markdown" }));
    const source = screen.getByLabelText("Markdown backlog", { exact: true });
    fireEvent.change(source, { target: { value: oldSource } });
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(finishOldPreview).toBeDefined());
    fireEvent.change(source, { target: { value: newSource } });
    await user.click(source);
    await user.keyboard("{Escape}");
    expect(source).toHaveValue(newSource);
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByText("<b>New task</b>")).toBeInTheDocument();
    expect(screen.getByText("Lane Imported · line 1")).toBeInTheDocument();
    expect(screen.getByText("Already active")).toBeInTheDocument();
    finishOldPreview?.(json({ candidates: [{ line: 1, title: "Old task", lane: "Old" }], skipped: [] }));
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    expect(screen.queryByText("Old task")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Import 1 card" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gateway timed out");
    await user.click(screen.getByRole("button", { name: "Import 1 card" }));
    expect(await within(screen.getByRole("region", { name: "Import Markdown" })).findByRole("status")).toHaveTextContent("Imported 1 card.");
    expect(options).toHaveFocus();
    expect(await screen.findByRole("link", { name: "Open <b>New task</b>" })).toBeInTheDocument();
    expect(randomUUID).toHaveBeenCalledTimes(1);
    const commits = fetch.mock.calls.filter(([input]) => String(input).endsWith("/imports/markdown"));
    expect(commits).toHaveLength(2);
    const expectedCandidates = [{ line: 1, title: "<b>New task</b>", lane: "Imported" }];
    expect(commits.map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ source: newSource, expectedCandidates, requestId: "10000000-0000-4000-8000-000000000001" }),
      JSON.stringify({ source: newSource, expectedCandidates, requestId: "10000000-0000-4000-8000-000000000001" }),
    ]);
  });

  it("loads a local Markdown file into the existing import preview", async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: [] });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      if (path.endsWith("/imports/markdown/preview")) return json({ candidates: [{ line: 1, title: "From file", lane: "General" }], skipped: [] });
      return json({ detail: `Unexpected request: ${path}` }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await user.click(await screen.findByText("More", { exact: true }));
    await user.click(screen.getByRole("button", { name: "Import Markdown" }));
    await user.upload(screen.getByLabelText("Or choose a Markdown file (.md or .txt)"), new File(["- [ ] From file"], "backlog.md", { type: "text/markdown" }));
    expect(await screen.findByLabelText("Markdown backlog", { exact: true })).toHaveValue("- [ ] From file");
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/imports/markdown/preview", expect.objectContaining({ body: JSON.stringify({ source: "- [ ] From file" }) })));
    expect(await screen.findByText("From file")).toBeInTheDocument();
  });

  it("creates, copies, revokes, and forgets project agent token secrets", async () => {
    const active = { id: "token-1", project: "aleph", label: "Release agent", createdAt: "2026-12-28T08:00:00Z", revokedAt: null };
    const revoked = { id: "token-2", project: "aleph", label: "Old agent", createdAt: "2026-12-27T08:00:00Z", revokedAt: "2026-12-28T07:00:00Z" };
    const created = { id: "token-3", project: "aleph", label: "CI agent", createdAt: "2026-12-28T09:00:00Z", revokedAt: null };
    let finishInitialTokenRead: ((response: Response) => void) | undefined;
    let finishCreate: ((response: Response) => void) | undefined;
    let tokenReads = 0;
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === "/api/v1/projects") return json({ projects: [{ slug: "aleph", name: "Aleph" }] });
      if (path === "/api/v1/projects/aleph/board") return json({ cards: [waitingCard] });
      if (path === "/api/v1/events") return new Response(new ReadableStream<Uint8Array>(), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      if (path === "/api/v1/projects/aleph/agent-tokens" && init?.method === "POST") {
        return new Promise<Response>((resolve) => { finishCreate = resolve; });
      }
      if (path === "/api/v1/projects/aleph/agent-tokens") {
        tokenReads += 1;
        if (tokenReads === 1) return new Promise<Response>((resolve) => { finishInitialTokenRead = resolve; });
        return json({ tokens: [active, revoked] });
      }
      if (path === "/api/v1/projects/aleph/agent-tokens/token-1/revoke") {
        return json({ ...active, revokedAt: "2026-12-28T09:30:00Z" });
      }
      if (path === "/api/v1/projects/aleph/agent-tokens/token-3/revoke") {
        return json({ ...created, revokedAt: "2026-12-28T09:30:00Z" });
      }
      return json({ detail: `Unexpected request: ${path}` }, 500);
    });
    vi.stubGlobal("fetch", fetch);
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal("confirm", confirm);
    const user = userEvent.setup();
    const clipboard = vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("denied"));
    render(<App />);

    await user.type(await screen.findByLabelText("Owner token"), "owner-secret");
    await user.click(screen.getByRole("button", { name: "Open Nagare" }));
    await screen.findByRole("heading", { name: "Aleph" });
    await user.click(screen.getByLabelText("Owner details"));
    await user.click(screen.getByRole("button", { name: "Agent tokens" }));

    const dialog = await screen.findByRole("dialog", { name: "Agent tokens for Aleph" });
    expect((within(dialog).getByLabelText("MCP URL") as HTMLInputElement).value).toMatch(/\/mcp$/);
    const create = within(dialog).getByRole("button", { name: "Create token" });
    await user.type(within(dialog).getByLabelText("Label"), "CI agent");
    expect(create).toHaveAttribute("aria-disabled", "true");
    await user.click(create);
    expect(fetch.mock.calls.filter(([input, init]) => String(input).endsWith("/agent-tokens") && init?.method === "POST")).toHaveLength(0);
    finishInitialTokenRead?.(json({ tokens: [active, revoked] }));
    expect(await within(dialog).findByText("Release agent")).toBeInTheDocument();
    expect(within(dialog).getByText("Old agent")).toBeInTheDocument();
    expect(within(dialog).getAllByText("Revoked").length).toBeGreaterThan(0);

    await user.click(create);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Close agent tokens" })).toHaveAttribute("aria-disabled", "true"));
    expect(within(dialog).getByRole("button", { name: "Revoke Release agent" })).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Close agent tokens" }));
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Wait for token creation to finish before closing.");
    finishCreate?.(json({ credential: created, token: "one-time-agent-secret" }, 201));
    const secret = await within(dialog).findByLabelText("Agent token");
    expect(secret).toHaveValue("one-time-agent-secret");
    expect(fetch).toHaveBeenCalledWith("/api/v1/projects/aleph/agent-tokens", expect.objectContaining({
      method: "POST", body: JSON.stringify({ label: "CI agent" }),
    }));
    expect(within(dialog).getByRole("button", { name: "Hide token" })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Label"), "Replacement agent");
    expect(within(dialog).getByRole("button", { name: "Create token" })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(dialog).getByRole("button", { name: "Create token" }));
    expect(fetch.mock.calls.filter(([input, init]) => String(input).endsWith("/agent-tokens") && init?.method === "POST")).toHaveLength(1);

    await user.click(within(dialog).getByRole("button", { name: "Copy agent token" }));
    await waitFor(() => expect(secret).toHaveFocus());
    expect(secret).toHaveProperty("selectionStart", 0);
    expect(secret).toHaveProperty("selectionEnd", "one-time-agent-secret".length);
    expect(within(dialog).getByRole("status")).toHaveTextContent("Agent token selected. Copy it manually.");
    expect(clipboard).toHaveBeenCalledWith("one-time-agent-secret");

    await user.click(within(dialog).getByRole("button", { name: "Revoke CI agent" }));
    expect(confirm).toHaveBeenCalledWith("Revoke agent token “CI agent”? Agents using it will lose access to Aleph.");
    await waitFor(() => expect(within(dialog).queryByRole("button", { name: "Revoke CI agent" })).not.toBeInTheDocument());
    expect(within(dialog).queryByLabelText("Agent token")).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Close agent tokens" }));
    await waitFor(() => expect(screen.queryByLabelText("Agent token")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Owner details")).toHaveFocus();

    await user.click(screen.getByLabelText("Owner details"));
    await user.click(screen.getByRole("button", { name: "Agent tokens" }));
    const reopened = await screen.findByRole("dialog", { name: "Agent tokens for Aleph" });
    expect(within(reopened).queryByLabelText("Agent token")).not.toBeInTheDocument();
  });
});
