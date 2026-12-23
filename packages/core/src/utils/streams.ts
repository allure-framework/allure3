import type { Readable, Writable } from "node:stream";

/**
 * Streams opened on a `FileHandle` with `autoClose: false` are never destroyed on their own, and
 * the handle stays referenced until they emit "close". `FileHandle.close()` waits for that
 * reference to be released, so leaving such a stream behind makes the close never settle: the
 * awaiting code hangs and the process may exit silently with code 0. Destroy them explicitly.
 */
export const closeStream = async (stream: Readable | Writable): Promise<void> => {
  if (stream.closed) {
    return;
  }

  await new Promise<void>((resolve) => {
    // only "close" tells us the handle reference has been released; an "error" is emitted before
    // it, so it must not end the wait -- but it still has to be swallowed, because releasing the
    // resources must not fail the operation the stream has already completed
    stream.once("error", () => {});
    stream.once("close", () => resolve());
    stream.destroy();
  });
};
