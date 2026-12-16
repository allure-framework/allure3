import { randomUUID } from "node:crypto";
import * as os from "node:os";

import type { TestResult } from "allure-js-commons";
import { FileSystemWriter } from "allure-js-commons/sdk/reporter";
import { defineConfig } from "vite-plus";

const resultsDir = "./allure-results";
const writer = new FileSystemWriter({ resultsDir });

// allure-vitest records hooks as steps. Publish the demo's timed hook steps as fixtures of the same attempt.
const writeNotebookFixtures = (result: TestResult) => {
  if (!result.titlePath?.includes("timelineFixtures.spec.ts")) {
    return;
  }

  const befores = result.steps.filter(({ name }) => name?.startsWith("Set up "));
  const afters = result.steps.filter(({ name }) => name?.startsWith("Tear down "));

  if (befores.length || afters.length) {
    writer.writeGroup({ uuid: randomUUID(), children: [result.uuid], befores, afters });

    result.steps = result.steps.filter((item) => !befores.includes(item) && !afters.includes(item));
  }
};

export default defineConfig({
  test: {
    // Vitest v4 compatibility: preserve mock call history.
    // Remove after tests no longer rely on calls from setup or earlier tests.
    // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
    // https://vitest.dev/guide/migration/#clearmocks-is-enabled-by-default
    clearMocks: false,
    setupFiles: ["./vitest.setup.ts"],
    reporters: [
      "default",
      [
        "allure-vitest/reporter",
        {
          resultsDir,
          listeners: [{ beforeTestResultWrite: writeNotebookFixtures }],
          links: {
            issue: {
              nameTemplate: "Issue #%s",
              urlTemplate: "https://issues.example.com/%s",
            },
            tms: {
              nameTemplate: "TMS #%s",
              urlTemplate: "https://tms.example.com/%s",
            },
            jira: {
              urlTemplate: "https://jira.example.com/browse/%s",
            },
          },
          environmentInfo: {
            os_platform: os.platform(),
            os_release: os.release(),
            os_version: os.version(),
            node_version: process.version,
          },
        },
      ],
    ],
  },
});
