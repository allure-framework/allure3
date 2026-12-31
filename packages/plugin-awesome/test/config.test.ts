import { ChartType, type ChartOptions } from "@allurereport/charts-api";
import { describe, expect, it } from "vite-plus/test";

import { AwesomePlugin } from "../src/plugin.js";

describe("Awesome chart configuration", () => {
  it.each([
    ["limit", -1],
    ["stabilizationPeriod", 0],
  ] as const)("rejects invalid %s during setup", (field, value) => {
    const charts: ChartOptions[] = [{ type: ChartType.StabilityDistribution, [field]: value }];

    const act = () => new AwesomePlugin({ charts });

    expect(act).toThrow(field);
  });
});

it("rejects an unknown default tab during setup", () => {
  // @ts-expect-error Config files can supply arbitrary strings at runtime.
  expect(() => new AwesomePlugin({ defaultTab: "qualityGates" })).toThrow(/defaultTab.*qualityGate\b/);
});
