import type { TimelineItem } from "@allurereport/core-api";

/**
 * Keep hosts and their items in order of first appearance. The shared Timeline
 * component groups threads and fixture lanes within each host.
 */
export const groupTimelineByHost = (items: TimelineItem[] = []) => {
  const groups = new Map<string, TimelineItem[]>();

  for (const item of items) {
    const hostItems = groups.get(item.host);

    if (hostItems) {
      hostItems.push(item);
    } else {
      groups.set(item.host, [item]);
    }
  }

  return Array.from(groups, ([host, data]) => ({ host, data }));
};
