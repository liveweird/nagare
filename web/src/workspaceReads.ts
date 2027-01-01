export type ReadReason = "load" | "changed";

interface ReadContext {
  signal: AbortSignal;
  canCommit: () => boolean;
}

interface Read<T> {
  load: (context: ReadContext) => Promise<T>;
  promise: Promise<T | undefined>;
  resolve: (value: T | undefined) => void;
  reject: (error: unknown) => void;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  superseded: boolean;
}

interface ReadSlot<T> {
  current: Read<T>;
  next?: Read<T>;
}

function createRead<T>(load: Read<T>["load"]): Read<T> {
  let resolve!: Read<T>["resolve"];
  let reject!: Read<T>["reject"];
  const promise = new Promise<T | undefined>((resolveRead, rejectRead) => {
    resolve = resolveRead;
    reject = rejectRead;
  });
  return { load, promise, resolve, reject, controller: new AbortController(), running: false, superseded: false };
}

// Keep at most one running read and one trailing read for a key. Each caller
// waits for the first usable snapshot that covers the change it asked about.
export function createWorkspaceReads<T>(delay: number) {
  const reads = new Map<string, ReadSlot<T>>();

  function schedule(key: string, slot: ReadSlot<T>) {
    const entry = slot.current;
    entry.timer = setTimeout(() => {
      entry.running = true;
      const canCommit = () => reads.get(key) === slot && !entry.superseded;
      const complete = (settle: () => void) => {
        if (reads.get(key) !== slot) return;
        const next = slot.next;
        if (next) {
          slot.current = next;
          slot.next = undefined;
          schedule(key, slot);
        } else {
          reads.delete(key);
        }
        // A successful post-write read can release its caller even if a
        // later live event already needs another snapshot.
        if (entry.superseded && next) void next.promise.then(entry.resolve, entry.reject);
        else settle();
      };
      const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(15_000)]);
      void entry.load({ signal, canCommit }).then(
        (result) => complete(() => entry.resolve(result)),
        (error) => complete(() => entry.reject(error)),
      );
    }, delay);
  }

  function read(key: string, load: Read<T>["load"], reason: ReadReason = "load"): Promise<T | undefined> {
    const slot = reads.get(key);
    if (slot) {
      if (slot.current.running && (reason === "changed" || slot.current.superseded)) {
        slot.next ??= createRead(load);
        return slot.next.promise;
      }
      return slot.current.promise;
    }
    const created = { current: createRead(load) };
    reads.set(key, created);
    schedule(key, created);
    return created.current.promise;
  }

  function invalidate(key: string) {
    const slot = reads.get(key);
    if (!slot?.current.running) return;
    slot.current.superseded = true;
    slot.next ??= createRead(slot.current.load);
  }

  function cancel(key: string) {
    const slot = reads.get(key);
    if (!slot) return;
    reads.delete(key);
    clearTimeout(slot.current.timer);
    slot.current.controller.abort();
    slot.current.resolve(undefined);
    slot.next?.resolve(undefined);
  }

  return { read, invalidate, cancel, cancelAll: () => reads.forEach((_, key) => cancel(key)) };
}
