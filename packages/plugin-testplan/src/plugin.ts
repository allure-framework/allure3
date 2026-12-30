import console from "node:console";

import { type TestPlanSelectionOptions, createFilteredTestPlan } from "@allurereport/core-api";
import type { AllureStore, Plugin, PluginContext } from "@allurereport/plugin-api";

interface TestPlanPluginOptions extends TestPlanSelectionOptions {
  fileName?: string;
}

export class TestPlanPlugin implements Plugin {
  constructor(readonly options: TestPlanPluginOptions = {}) {}

  done = async (context: PluginContext, store: AllureStore): Promise<void> => {
    const { reportFiles } = context;
    const testResults = await store.allTestResults();
    const testPlan = createFilteredTestPlan(testResults, this.options);

    if (!testPlan) {
      const msg = this.options.mutedOnly ? "no muted tests found" : "no tests included in test plan";
      console.log(`${msg}, skipping the generation`);
      return;
    }

    const { fileName = "testplan.json" } = this.options;
    const result = Buffer.from(JSON.stringify(testPlan), "utf-8");

    await reportFiles.addFile(fileName, result);
  };
}
