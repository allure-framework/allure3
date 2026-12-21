import { useCallback, useEffect, useMemo, useState } from "preact/hooks";

import type { TimelineData } from "../types.js";

export const useDurationRange = (data: TimelineData) => {
  const durationDomain = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;

    for (const group of data) {
      for (const segment of group.segments) {
        min = Math.min(min, segment.val);
        max = Math.max(max, segment.val);
      }
    }

    return [min, max] as const;
  }, [data]);

  const [minDuration, setMinDuration] = useState<number>(durationDomain[0]);
  const [maxDuration, setMaxDuration] = useState<number>(durationDomain[1]);

  useEffect(() => {
    setMinDuration(durationDomain[0]);
  }, [durationDomain[0]]);

  useEffect(() => {
    setMaxDuration(durationDomain[1]);
  }, [durationDomain[1]]);

  const handleDurationChange = useCallback((min: number, max: number) => {
    setMinDuration(min);
    setMaxDuration(max);
  }, []);

  return { durationRange: [minDuration, maxDuration] as const, handleDurationChange, durationDomain };
};
