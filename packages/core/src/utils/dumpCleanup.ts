import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";

import type { RealtimeChannel } from "./realtimeChannel.js";

// Watch skips final plugin hooks when dumping on exit. A listener waiting
// for one of those hooks can still need its files until Node exits.
const pending = new Set<string>();

const cleanupOnExit = () => {
  for (const dir of pending) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // One inaccessible directory must not prevent cleanup of the others.
    }
  }
};

export const cleanupDumpDirectories = (dirs: string[], channel: RealtimeChannel) => {
  const cleaning = channel.cleanupWhenIdle(async () => {
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      if (pending.delete(dir) && pending.size === 0) {
        process.off("exit", cleanupOnExit);
      }
    }
  });

  if (cleaning) {
    return cleaning;
  }

  cleanupDumpDirectoriesOnExit(dirs);
};

// A late restore may have no subsequent dump to release its files.
export const cleanupDumpDirectoriesOnExit = (dirs: string[]) => {
  if (!dirs.length) {
    return;
  }
  // An earlier report may have queued cleanup before this report registered its exit listeners.
  process.off("exit", cleanupOnExit);
  process.once("exit", cleanupOnExit);
  for (const dir of dirs) {
    pending.add(dir);
  }
};
