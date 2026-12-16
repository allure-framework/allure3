import { describe, expect, it, vi } from "vite-plus/test";

import { createLeafLocalizer } from "../../src/utils/tree";

describe("utils > tree", () => {
  it("should localize resolution tooltip with the resolution description key", () => {
    const tooltip = vi.fn((key: string) => `localized:${key}`);
    const localizeLeaf = createLeafLocalizer({ tooltip });
    const leaf = localizeLeaf({
      id: "history-1",
      nodeId: "tr-1",
      name: "failed test",
      resolution: "issue",
      status: "failed",
      flaky: false,
      retry: false,
    });

    expect(tooltip).toHaveBeenCalledWith("resolution.issue");
    expect(leaf.tooltips?.resolution).toBe("localized:resolution.issue");
  });

  it("should defer formatting the leaf's duration tooltip until the tooltip asks for it", () => {
    const timeRange = vi.fn((start?: number, stop?: number) => `range:${start}-${stop}`);
    const localizeLeaf = createLeafLocalizer({ tooltip: (key: string) => key, timeRange });
    const leaf = localizeLeaf({
      nodeId: "tr-1",
      name: "slow test",
      status: "passed",
      start: 1779887536194,
      stop: 1779887537802,
      duration: 1608,
      flaky: false,
      retry: false,
    });

    expect(timeRange).not.toHaveBeenCalled();
    expect(leaf.getDurationTooltip?.()).toBe("range:1779887536194-1779887537802");
    expect(timeRange).toHaveBeenCalledWith(1779887536194, 1779887537802);
  });

  it("should leave the duration tooltip empty when no formatter is supplied", () => {
    const localizeLeaf = createLeafLocalizer({ tooltip: (key: string) => key });
    const leaf = localizeLeaf({
      nodeId: "tr-1",
      name: "slow test",
      status: "passed",
      duration: 1608,
      flaky: false,
      retry: false,
    });

    expect(leaf.getDurationTooltip).toBeUndefined();
  });

  it("should leave the duration tooltip empty when the leaf has no timestamps", () => {
    const localizeLeaf = createLeafLocalizer({
      tooltip: (key: string) => key,
      timeRange: (start?: number, stop?: number) => `${start}-${stop}`,
    });
    const leaf = localizeLeaf({
      nodeId: "tr-1",
      name: "slow test",
      status: "passed",
      duration: 1608,
      flaky: false,
      retry: false,
    });

    expect(leaf.getDurationTooltip).toBeUndefined();
  });

  it("should leave the duration tooltip empty when the timestamps are outside the valid Date range", () => {
    const timeRange = vi.fn((start?: number, stop?: number) => `${start}-${stop}`);
    const localizeLeaf = createLeafLocalizer({ tooltip: (key: string) => key, timeRange });
    const invalid = 1779887537802000000;
    const leaf = localizeLeaf({
      nodeId: "tr-1",
      name: "slow test",
      status: "passed",
      start: invalid,
      stop: invalid,
      duration: 1608,
      flaky: false,
      retry: false,
    });

    expect(leaf.getDurationTooltip).toBeUndefined();
    expect(timeRange).not.toHaveBeenCalled();
  });
});
