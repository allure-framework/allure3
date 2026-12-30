# Performance integrations

Allure 3 uses Allure JS integrations for native Node.js measures and AQL benchmarks.

## Generator measures

`ALLURE_PERF_METRICS=1` enables native measures for generator stages. The generator only creates measures with stable metric keys and clears its unique marks. It does not install an observer or an Allure runtime, collect Allure results, write metric files, or insert its own measurements into report history.

The dedicated performance probe requires `allure-node-performance` 3.17.0 or later. The probe starts
one instrumentation session and calls `stop()` to publish or `stop.discard()` to drop all collected
measures before the test runtime ends. Ordinary core unit tests do not start this session.
File-level `afterAll` publication does not reach the current Allure Vitest reporter.
Only one instrumentation session can run per worker at a time. Parallel workers have independent observers.
The Allure reporter provides the runtime and writes collected measures as `<uuid>-metric.json` batches
(`<uuid>-perf.json` with older reporters) in its results directory. Profiling leaves application measures
in the native timeline.

A standalone `allure generate` invocation no longer writes self-profiling files, even with the flag enabled. Integration calls without a configured runtime follow Allure JS's standard no-op behavior. The old workload counters and aggregated `.totalMs`/`.avgMs` metrics have been removed; high-frequency store and reader operations are not measured individually.

## CI report generation probe

CI runs a dedicated core probe with the normal Allure reporter:

`yarn workspace @allurereport/core test --config=vitest.perf.config.ts`

The probe is excluded from normal test discovery. It restores downloaded result dumps and generates
an unpublished report in the test process. The native `allure.total` measure covers restore and generation.
`ALLURE_PERF_DUMPS` overrides the default repository-relative `allure-results-*/*.zip` input glob.
The probe fails if no archives match or no visible tests remain after restore.

`ALLURE_RESULTS_DIR` selects the reporter output directory. CI restores the test dumps from
`test-dumps/*.zip` and records the probe result in `allure-results-performance.zip`.
With an expected ZIP list, the probe publishes timings only after a successful run with complete
restore coverage. A partial restore can still pass and produce diagnostics without any timings.
A rerun can combine earlier test archives with a newly produced archive and measure the full set again.
A local probe without a configured roster still publishes timings on success.

The main report restores this dump once and persists the available metrics in history.
When combining inputs, include each recording once.

The **Measure report performance and size** job summary lists expected, downloaded and restored ZIPs,
plus missing, unexpected and duplicate inputs. Bytes are the compressed file sizes. The summary also
shows the restored store's total attempts, visible results (excluding retries), and distinct environments.
A restored ZIP is confirmed by its name and path in the probe report's artifacts manifest. For an outer
ZIP containing nested dumps, that confirmation means at least one nested dump restored. Complete path
coverage describes the ZIP roster. A confirmed ZIP can still contain failed tests or missing attachments.

The separate `probe-inputs-<attempt>` artifact contains a small versioned JSON file. It is uploaded even
if the probe fails, when a complete diagnostic file is available. For a local run, set `ALLURE_PROBE_CONTEXT` to
a writable JSON path outside the reporter results, or set `GITHUB_STEP_SUMMARY` to capture the summary.
Diagnostics or a configured roster put the report in a fresh directory under `out/`. Otherwise the
report uses `out/performance-probe`. CI supplies `ALLURE_PROBE_PROFILE=validate-flat-v1` and
`ALLURE_PROBE_EXPECTED` (a JSON array of ZIP names). Setting just one variable or using an invalid
profile suppresses timings. Without a roster, expected inputs and coverage are unknown.
If the report entry page or manifest cannot be read, restore confirmation is unknown.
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
