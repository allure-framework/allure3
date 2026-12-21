import { renderHook } from "@testing-library/preact";
import { expect, it } from "vite-plus/test";

import { toTimelineData } from "../utils.js";
import { useDurationRange } from "./useDurationRange.js";

it("updates both duration bounds for a thread with 150,000 segments", () => {
  const [row] = toTimelineData(
    [
      {
        id: "test",
        name: "Test",
        host: "host",
        thread: "worker",
        start: 1,
        duration: 2,
        status: "passed",
        flaky: false,
        isRetry: false,
        retryHash: null,
      },
    ],
    "timeline",
  );
  const [segment] = row.segments;
  const { result, rerender } = renderHook(useDurationRange, { initialProps: [row] });
  expect(result.current.durationRange).toEqual([2, 2]);

  rerender([
    {
      ...row,
      segments: [{ ...segment, val: 0.5 }, ...Array<typeof segment>(150_000).fill(segment), { ...segment, val: 17 }],
    },
  ]);

  expect(result.current.durationDomain).toEqual([0.5, 17]);
  expect(result.current.durationRange).toEqual([0.5, 17]);
});
