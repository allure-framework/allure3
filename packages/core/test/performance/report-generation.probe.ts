import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_ENVIRONMENT } from "@allurereport/core-api";
import { glob } from "glob";
import { expect, test, vi } from "vite-plus/test";

import { readConfig } from "../../src/config.js";
import { AllureReport } from "../../src/report.js";
import { measurePerf, PERF_METRIC_NAMES } from "../../src/utils/perf.js";
import {
  clearProbeContext,
  describeProbeInputs,
  inspectProbeInputs,
  readProbeProfile,
  readProbeRestores,
  writeProbeInputs,
} from "./inputs.js";

test("generates a report from CI dumps with native performance measures", async () => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const contextPath = process.env.ALLURE_PROBE_CONTEXT && resolve(root, process.env.ALLURE_PROBE_CONTEXT);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  const diagnose = Boolean(contextPath || summaryPath);
  const profile = diagnose
    ? readProbeProfile(process.env.ALLURE_PROBE_PROFILE, process.env.ALLURE_PROBE_EXPECTED)
    : null;
  let files: Awaited<ReturnType<typeof inspectProbeInputs>> = [];
  let output: string | undefined;
  let volume: { attempts: number; visible: number; environments: number } | null = null;

  try {
    if (contextPath) {
      await clearProbeContext(contextPath);
    }
    const dumps = await glob(process.env.ALLURE_PERF_DUMPS ?? "allure-results-*/*.zip", {
      cwd: root,
      absolute: true,
    });
    expect(dumps.length, "CI performance probe requires at least one dump archive").toBeGreaterThan(0);

    if (diagnose) {
      // readConfig sets the report cwd to this root, even when Vitest runs from packages/core.
      files = await inspectProbeInputs(dumps, root);
    }
    let reportOutput = resolve(root, "out/performance-probe");
    if (diagnose) {
      const out = resolve(root, "out");
      await mkdir(out, { recursive: true });
      reportOutput = output = await mkdtemp(resolve(out, "performance-probe-"));
    }
    const config = await readConfig(root, ".github/allurerc.perf.mjs", { output: reportOutput });
    const report = new AllureReport(config);

    vi.stubEnv("ALLURE_PERF_METRICS", "1");
    await measurePerf(PERF_METRIC_NAMES.allureTotal, async () => {
      await report.restoreState(dumps.sort());
      await report.start();
      await report.done();
    });

    const results = await report.store.allTestResults({ includeRetries: true });
    const environments = new Set<string>();
    let visible = 0;
    for (const result of results) {
      environments.add(result.environment ?? DEFAULT_ENVIRONMENT);
      if (!result.isRetry) {
        visible += 1;
      }
    }
    volume = { attempts: results.length, visible, environments: environments.size };
    expect(visible, "CI performance probe requires at least one visible test result").toBeGreaterThan(0);
  } finally {
    vi.unstubAllEnvs();
    if (diagnose) {
      try {
        const restored = output ? await readProbeRestores(output) : null;
        await writeProbeInputs(describeProbeInputs(files, restored, profile, volume), contextPath, summaryPath);
      } catch {
        console.warn("Could not collect performance probe input diagnostics");
      }
    }
  }
});
