import { createHash } from "node:crypto";
import type { Response } from "express";

export class StreamQuota {
  readonly #streams = new Map<string, Set<Response>>();
  #closed = false;

  constructor(private readonly limit: number) {}

  reserve(authorization: string, response: Response): boolean {
    if (this.#closed || response.destroyed || response.writableEnded) {
      response.destroy();
      return false;
    }

    // Both browser and direct bearer authentication resolve to the upstream credential.
    const token = authorization.replace(/^bearer[ \t]+/i, "").trim();
    const key = createHash("sha256").update(token).digest("base64");
    const existing = this.#streams.get(key);
    if (existing && existing.size >= this.limit) {
      response.status(429).set({
        "Cache-Control": "no-store",
        "Retry-After": "5",
      }).type("application/problem+json").json({
        type: "about:blank",
        title: "Too Many Requests",
        status: 429,
        detail: "This credential already has too many open event streams",
      });
      return false;
    }

    const streams = existing ?? new Set<Response>();
    this.#streams.set(key, streams);
    streams.add(response);
    const release = () => {
      response.off("finish", release);
      response.off("close", release);
      streams.delete(response);
      if (streams.size === 0) this.#streams.delete(key);
    };
    response.once("finish", release);
    response.once("close", release);
    return true;
  }

  close(): void {
    this.#closed = true;
    for (const streams of this.#streams.values()) {
      for (const response of streams) response.destroy();
    }
  }
}
