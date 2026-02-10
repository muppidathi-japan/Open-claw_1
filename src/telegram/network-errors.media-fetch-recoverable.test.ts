import { describe, expect, it } from "vitest";
import { isRecoverableTelegramNetworkError } from "./network-errors.js";

describe("isRecoverableTelegramNetworkError – MediaFetchError", () => {
  /** Lightweight stand-in for `MediaFetchError` from `media/fetch.ts` */
  class MediaFetchError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "MediaFetchError";
      this.code = code;
    }
  }

  it("recognises MediaFetchError with fetch_failed code as recoverable", () => {
    const err = new MediaFetchError(
      "fetch_failed",
      "Failed to fetch media from https://api.telegram.org/file/bot.../voice/file_110.oga: TypeError: fetch failed",
    );
    expect(isRecoverableTelegramNetworkError(err)).toBe(true);
  });

  it("recognises MediaFetchError with fetch_failed in send context", () => {
    const err = new MediaFetchError(
      "fetch_failed",
      "Failed to fetch media from https://example.com/photo.jpg: TypeError: fetch failed",
    );
    // In send context, message matching is disabled, but MediaFetchError code check is unconditional
    expect(isRecoverableTelegramNetworkError(err, { context: "send" })).toBe(true);
  });

  it("does not treat MediaFetchError with http_error code as recoverable (non-transient)", () => {
    const err = new MediaFetchError(
      "http_error",
      "Failed to fetch media from https://example.com: HTTP 404 Not Found",
    );
    expect(isRecoverableTelegramNetworkError(err, { context: "send" })).toBe(false);
  });

  it("does not treat MediaFetchError with max_bytes code as recoverable", () => {
    const err = new MediaFetchError(
      "max_bytes",
      "Failed to fetch media: content length 50000000 exceeds maxBytes 5242880",
    );
    expect(isRecoverableTelegramNetworkError(err, { context: "send" })).toBe(false);
  });

  it("handles MediaFetchError wrapped inside a cause chain", () => {
    const inner = new MediaFetchError(
      "fetch_failed",
      "Failed to fetch media: TypeError: fetch failed",
    );
    const outer = Object.assign(new Error("media processing failed"), { cause: inner });
    expect(isRecoverableTelegramNetworkError(outer)).toBe(true);
  });
});
