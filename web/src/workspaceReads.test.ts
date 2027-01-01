import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceReads } from "./workspaceReads";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

describe("workspace reads", () => {
  afterEach(() => vi.useRealTimers());

  it("uses one scheduled read for a local refresh and its live notification", async () => {
    vi.useFakeTimers();
    const reads = createWorkspaceReads<number>(50);
    const load = vi.fn(async () => 1);
    const pending = reads.read("board:nagare", load);

    expect(reads.read("board:nagare", load, "changed")).toBe(pending);
    await vi.advanceTimersByTimeAsync(50);

    await expect(pending).resolves.toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("holds one request in flight, fences an older snapshot after a write, and reads once more", async () => {
    vi.useFakeTimers();
    const reads = createWorkspaceReads<number>(50);
    const first = deferred<number>();
    const committed: number[] = [];
    let request = 0;
    const pending = reads.read("board:nagare", async ({ canCommit }) => {
      request++;
      const snapshot = request === 1 ? await first.promise : 2;
      if (canCommit()) committed.push(snapshot);
      return snapshot;
    });

    await vi.advanceTimersByTimeAsync(50);
    reads.invalidate("board:nagare");
    const trailing = reads.read("board:nagare", async () => 3, "changed");
    for (let i = 0; i < 10; i++) expect(reads.read("board:nagare", async () => 3, "changed")).toBe(trailing);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toBe(1);

    first.resolve(1);
    await vi.advanceTimersByTimeAsync(50);
    await expect(pending).resolves.toBe(2);
    expect(committed).toEqual([2]);
  });

  it("does not keep a writer waiting for a later unrelated notification", async () => {
    vi.useFakeTimers();
    const reads = createWorkspaceReads<number>(50);
    const first = deferred<number>();
    const writer = reads.read("board:nagare", () => first.promise);
    await vi.advanceTimersByTimeAsync(50);

    const latest = vi.fn(async () => 2);
    const notification = reads.read("board:nagare", latest, "changed");
    first.resolve(1);
    await expect(writer).resolves.toBe(1);
    expect(latest).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(50);
    await expect(notification).resolves.toBe(2);
  });

  it("cancels the former session's running and scheduled reads", async () => {
    vi.useFakeTimers();
    const reads = createWorkspaceReads<number>(50);
    const first = deferred<number>();
    let runningSignal: AbortSignal | undefined;
    let committed = false;
    const running = reads.read("board:nagare", async ({ signal, canCommit }) => {
      runningSignal = signal;
      const snapshot = await first.promise;
      committed = canCommit();
      return snapshot;
    });
    await vi.advanceTimersByTimeAsync(50);
    const unused = vi.fn(async () => 2);
    const scheduled = reads.read("archive:nagare", unused);

    reads.cancelAll();
    first.resolve(1);
    await vi.advanceTimersByTimeAsync(50);

    await expect(running).resolves.toBeUndefined();
    await expect(scheduled).resolves.toBeUndefined();
    expect(runningSignal?.aborted).toBe(true);
    expect(committed).toBe(false);
    expect(unused).not.toHaveBeenCalled();
  });
});
