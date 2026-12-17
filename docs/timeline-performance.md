# Timeline performance

The time spent building `widgets/timeline.json` and the time users wait for a graph are separate measurements.
Both can be inspected in the main report under **Metrics → Table**. Expand a row to compare previous runs.

## What the numbers mean

| Metric key | Start | End |
| --- | --- | --- |
| `generate.plugin.awesome.timeline` | The generator calls `generateTimeline` on the CI dumps | The writer finishes writing the Timeline widget |
| `allure.report.ui.awesome.tree` | Browser navigation time origin | The first test tree section title has a layout box |
| `allure.report.ui.awesome.timeline` | The loaded tree navigates to `#timeline` | All 10,000 SVG segments exist and the last has positive width |
| `allure.report.ui.awesome.testResult` | Navigation through the first test's Timeline link | The test result title reads `Test 0` |

The [browser measurement](../packages/e2e/measurements/ui.test.ts) uses a local Awesome directory report
with ten suites, one host and one thread. Each of the 10,000 passing tests lasts 10 ms and starts 20 ms
after the previous one. Every test has its own interval. The fixture deliberately stresses long rows.
Spreading the same attempts across many threads or grouping coincident intervals changes the work considerably.

Chromium uses a 1440 × 900 viewport and reduced motion. The report is generated once outside the timings.
One navigation through all three screens warms the server. Three more navigations each use a fresh browser
context with an empty HTTP cache. The probe measures elapsed time using the page's `performance.now()` clock.
Readiness is sampled at frame cadence, so short times can vary by a frame. The measurements include loading
and rendering work through the stated DOM conditions. They do not measure the end of a paint or input latency.

The probe emits one median in milliseconds per key through `metric()`. Lower values are better.
The browser version and the three raw observations are attached to the Playwright result. For these rows,
the count in Metrics is one per run. `timeline: false` keeps these medians out of the interval diagram on
**Metrics → Timeline**, which displays actual spans. The execution Timeline remains available as usual.
There is no additional instrumentation in user reports.

## CI and history

The [validation workflow](../.github/workflows/validate.yml) runs the probe once on the first Linux E2E shard
after its regular tests. It reuses Chromium. The measurements job runs the output-size checks separately.
The `allure-results-ui` artifact keeps the raw Playwright result and samples at the root and the three
`*-metric.json` files in `metrics/`. The report job restores the native dumps and reads only this subdirectory
from the browser artifact. The navigation probe adds no test to the main report's quality gate. A missing
artifact leaves a gap. There is no timing threshold or placeholder zero.

The first successful observation establishes a baseline. A delta needs a previous value for the same key in
the report's history. Compare like runners and browser versions. Keep the workload and readiness conditions
fixed for a series. If they change substantially, start a new series or document the break in comparability.

## Local checks

After installing the locked dependencies and the matching Playwright Chromium, run from the repository root.
Use the [Allure Test Agent guide](allure-test-agent.md) to inspect the run and test artifacts.

```sh
yarn build
results=$(mktemp -d)
yarn allure agent --results-dir "$results" --expect-label module=e2e --expect-tests 1 \
  -- env ALLURE_RESULTS_DIR="$results" yarn workspace @allurereport/e2e exec playwright test \
  --config=playwright.measurements.config.ts measurements/ui.test.ts
```

Use a fresh directory for each build. Run the same probe against both builds, alternating their order and
keeping other work off the measurement machine. For a revision that predates the probe, copy the measurement
test into that checkout after building it. Keep each report's own compiled frontend and generator.

For changes to the shared component, also compare Awesome and Classic using the same input files.
Vary attempts per thread, host count, the number of distinct intervals, shared fixtures and environments.
Check both the data and actual interactions. A faster view with missing attempts is a failed comparison.

## Behavior to preserve

- The generator owns attempt IDs, times, environment-specific fixture placement and owner links.
  Awesome applies the selected environment before both frontends group by host in first-seen order.
- Within a host and thread, a repeated ID that already owns a segment is skipped. Equal start and end
  times share a segment. The first attempt supplies its link, status and retry flag. The tooltip keeps
  the names in input order. Missing times that yield `NaN` do not match. Fixtures keep separate lanes.
- Duration filtering covers attempts and fixtures. The caption counts test attempts, including grouped
  attempts, independently of horizontal zoom. The row axis and the segments use the same vertical scale.
- The first drag after opening the report must zoom without a prior resize. Resetting zoom restores every
  interval allowed by the active duration filter. Check navigation, keyboard focus and tooltips in both UIs.

The grouping pass uses temporary maps and sets proportional to the number of rows and distinct attempts.
It avoids scanning all prior segments for each new attempt. Rendering still creates an SVG link and a
rectangle for each visible interval. Measure browser timings separately from the cost of grouping.
