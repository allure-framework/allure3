# Performance integrations

Allure 3 uses Allure JS 3.15 integrations for native Node.js measures and AQL benchmarks.

## Generator measures

`ALLURE_PERF_METRICS=1` enables native measures for generator stages. The generator only creates measures with stable metric keys and clears its unique marks. It does not install an observer or an Allure runtime, collect Allure results, write metric files, or insert its own measurements into report history.

Instrumentation belongs to the dedicated performance probe, not to ordinary core unit tests. Only `vitest.perf.config.ts` installs the performance setup; helper tests may create synthetic native measures, but do not publish them into the CI report. The probe setup starts an `allure-node-performance` session in `beforeEach` and stops it in `afterEach`, while the test runtime context is active. File-level `afterAll` publication does not reach the reporter in the current Allure Vitest/Vite+ combination. Tests sharing a worker must not run concurrent instrumentation sessions; parallel workers have independent observers. The configured Allure test reporter provides the runtime and writes collected measures as `<uuid>-metric.json` batches (`<uuid>-perf.json` with older reporters) in its results directory. Application measures remain in the native timeline; profiling does not clear entries belonging to other callers.

A standalone `allure generate` invocation no longer writes self-profiling files, even with the flag enabled. Integration calls without a configured runtime follow Allure JS's standard no-op behavior. The old workload counters and aggregated `.totalMs`/`.avgMs` metrics have been removed; high-frequency store and reader operations are not measured individually.

## CI report generation probe

CI runs a dedicated core probe with the normal Allure reporter:

`yarn workspace @allurereport/core test --config=vitest.perf.config.ts`

The probe is excluded from normal test discovery. It restores downloaded result dumps and generates an unpublished report in the same process as the test runtime. `ALLURE_PERF_DUMPS` may override the default repository-relative `allure-results-*/*.zip` input glob; missing archives fail the probe. The native `allure.total` measure includes restore and generation.

`ALLURE_RESULTS_DIR` selects the reporter output directory. CI restores the test dumps from
`test-dumps/*.zip` and records the generation probe and its measures in `allure-results-performance.zip`.
The main report restores this dump once and persists the metrics in history. There is no self-profiling
snapshot or second generation of plugin files. When combining inputs, include each recording once.

The **Measure report performance and size** job summary lists expected, downloaded and restored ZIPs,
plus missing, unexpected and duplicate inputs. Bytes are the compressed file sizes. The summary also
shows the restored store's total attempts, visible results (excluding retries), and distinct environments.
A restored ZIP is confirmed by its name and path in the probe report's artifacts manifest. For an outer
ZIP containing nested dumps, that confirmation means at least one nested dump restored. Complete path
coverage describes the ZIP roster. A confirmed ZIP can still contain failed tests or missing attachments.

The separate `probe-inputs-<attempt>` artifact contains a small versioned JSON file. It is uploaded even
if the probe fails, when a complete diagnostic file is available. For a local run, set `ALLURE_PROBE_CONTEXT` to
a writable JSON path outside the reporter results, or set `GITHUB_STEP_SUMMARY` to capture the summary.
Either option puts the measured report in a fresh directory under `out/`. With both unset, the report
uses `out/performance-probe`. CI supplies `ALLURE_PROBE_PROFILE=validate-flat-v1` and
`ALLURE_PROBE_EXPECTED` (a JSON array of ZIP names). Without that roster, expected inputs and
coverage are unknown. If the report entry page or manifest cannot be read, restore confirmation is unknown.
Diagnostic collection runs outside the generation measure.

## Awesome browser timings

The first E2E shard uses its installed Chromium to measure opening the tree, navigating to Timeline and
following a test result link on a fixed 10,000-test report. The report job imports the three median values
from the `metrics/` directory of `allure-results-ui` alongside the generator measures. Look for **Awesome UI (10,000 tests)**
in **Metrics → Table**. The existing `generate.plugin.awesome.timeline` measures the generator's work.

See [Timeline performance](timeline-performance.md) for the measurement boundaries, the history keys and
the local comparison procedure.

## AQL benchmarks

AQL performance tests use Tinybench 6 and `allure-tinybench` with fixed iteration counts, no timed loop, and no warmup. Their existing latency thresholds remain assertions on a completed task's mean `period` in milliseconds. Each scenario publishes a stable `aql.*` key through the test reporter's runtime.

The harness changed from a manual timing loop to Tinybench. Keys and thresholds are retained, but historical values are not guaranteed to be directly comparable across the migration.

Use separate `Bench` instances for independent concurrent runs. Outside a configured reporter, the integration uses the standard no-op runtime and does not write files itself. Titles, units, groups, and preferred value direction belong in `allurerc.mjs`.

## CLI bundle size

The bundle-size workflow measures the installed CLI footprint with `scripts/allure-bundle-size.mjs`. It records
the Allure code, dependencies, and total size in bytes, plus the number of installed external packages. The count
includes direct and transitive packages and counts nested copies separately. Pull requests measure both the base
commit and the merge checkout on the same Linux runner. The report uses `metricMax` to check the code and dependency sizes against that
base measurement plus the allowed growth. Maintainers can use `/update-bundle-baseline` on same-repository PRs
to approve a larger increase. The command measures the merge checkout on the same runner type and publishes a
signed CI commit with the measured baseline. The approval applies to that PR and its current base and head.
Run the command again after either changes. For forks the command provides the measurement as an artifact.
Manual bundle-size runs use the checked-in baseline.

To generate a report against the checked-in baseline after `yarn build`:

```sh
node scripts/allure-bundle-size.mjs --allure-results ./out/bundle-size-results
yarn allure generate ./out/bundle-size-results --config .github/allure-bundle-size.config.mjs --output ./out/bundle-size-report
```

The report job also runs Playwright tests that build the CLI and generate Awesome reports in single-file and
directory modes. They use the public `metric()` API to record the size of the CLI's `dist` directory, the
single-file HTML, and the raw and gzipped JavaScript totals in the directory report. These measurements have
their own history. The bundle-size quality gate compares the installed CLI footprint.

A metric definition can set `timeline: false` to omit its measurements from the Awesome Timeline. Metrics are
included by default. This setting preserves the metric’s table, history, and quality-gate values. A hidden parent
still groups visible descendants in Timeline.
