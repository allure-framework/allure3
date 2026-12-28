import { defaultVitestConfig } from "@allurereport/common-config";
import { mergeConfig } from "vite-plus";

export default mergeConfig(
  defaultVitestConfig(import.meta.dirname, {
    include: ["./test/performance/report-generation.probe.ts"],
  }),
  {
    test: {
      testTimeout: 1_200_000,
    },
  },
);
