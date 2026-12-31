# Metrics Plugin

[<img src="https://allurereport.org/public/img/allure-report.svg" height="85px" alt="Allure Report logo" align="right" />](https://allurereport.org "Allure Report")

- Learn more about Allure Report at https://allurereport.org
- 📚 [Documentation](https://allurereport.org/docs/) – discover official documentation for Allure Report
- ❓ [Questions and Support](https://github.com/orgs/allure-framework/discussions/categories/questions-support) – get help from the team and community
- 📢 [Official announcements](https://github.com/orgs/allure-framework/discussions/categories/announcements) – be in touch with the latest updates
- 💬 [General Discussion ](https://github.com/orgs/allure-framework/discussions/categories/general-discussion) – engage in casual conversations, share insights and ideas with the community

---

## Overview

This plugin exports the metrics of a test run to [Prometheus](https://prometheus.io) and [InfluxDB](https://www.influxdata.com). It is the Allure 3 counterpart of the `PrometheusExportPlugin` and `InfluxDbExportPlugin` from Allure 2 and keeps their metric names and file formats, so existing dashboards and scrapers continue to work.

Each export writes a file to the report directory and, optionally, pushes the same data to Prometheus Pushgateway or to the InfluxDB write API.

## Install

Use your favorite package manager to install the package:

```shell
npm add @allurereport/plugin-metrics
yarn add @allurereport/plugin-metrics
pnpm add @allurereport/plugin-metrics
```

Then, add the plugin to the Allure configuration file:

```diff
import { defineConfig } from "allure";

export default defineConfig({
  name: "Allure Report",
  output: "./allure-report",
  historyPath: "./history.jsonl",
  plugins: {
+    metrics: {
+      options: {
+        prometheus: { labels: { team: "qa", branch: "main" } },
+        influxdb: true,
+      },
+    },
  },
});
```

If neither `prometheus` nor `influxdb` is set, both exports are enabled with the defaults, as it was in Allure 2.

## Options

| Option               | Description                                                                                                  | Type                         | Default |
|----------------------|--------------------------------------------------------------------------------------------------------------|------------------------------|---------|
| `prometheus`         | Prometheus export. `true` enables it with the defaults                                                       | `boolean \| PrometheusOptions` | both enabled when nothing is set |
| `influxdb`           | InfluxDB export. `true` enables it with the defaults                                                         | `boolean \| InfluxDbOptions`   | both enabled when nothing is set |
| `exportRunMetrics`   | Export values recorded with the Allure metrics API as `launch_metric_<key>`, averaged per key               | `boolean`                    | `false` |
| `failOnPushError`    | Fail the report generation when a push fails. Otherwise only a warning is printed                            | `boolean`                    | `false` |
| `pushTimeout`        | Timeout of a single push request, in milliseconds                                                            | `number`                     | `10000` |

The deprecated `performanceMetrics` option is still accepted when `exportRunMetrics` is omitted.

Allure converts time measurements to the [configured unit](../../docs/quality_gates.md#metric-units) before
export. For example, `14 ms` and `0.014 s` produce a single value of `14` when the metric uses `ms`. If the
units remain incompatible, the exporter skips that key and still exports the other metrics.

### `prometheus`

| Option        | Description                                                                                                                                                           | Type                                 | Default                      |
|---------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------|------------------------------|
| `fileName`    | Path of the file relative to the report directory. Absolute paths are written to that location instead                                                                                  | `string`                             | `export/prometheusData.txt`  |
| `labels`      | Labels added to every line. A string is used as is (`team="qa",env="ci"`), an object is rendered and escaped. Falls back to `ALLURE_PROMETHEUS_LABELS` (or `allure.prometheus.labels`) environment variable | `string \| Record<string, string>` | none                         |
| `pushgateway` | Pushes the metrics to Pushgateway with `PUT /metrics/job/<job>/<key>/<value>`                                                                                           | `PushgatewayOptions`                 | no push                      |

`pushgateway` options: `url` (required), `job` (default `allure`), `grouping` (extra grouping keys), and `authorization` / `authorizationEnv` (the `Authorization` header value or the name of the environment variable that holds it). Grouping values that contain a `/` or are empty are sent in the `<label>@base64/<value>` form the Pushgateway requires (URL-safe base64 without padding, a single `=` for an empty value).

### `influxdb`

| Option     | Description                                                                           | Type              | Default                    |
|------------|---------------------------------------------------------------------------------------|-------------------|----------------------------|
| `fileName` | Path of the file relative to the report directory. Absolute paths are written to that location instead | `string`          | `export/influxDbData.txt`  |
| `push`     | Pushes the metrics to the write API                                                   | `InfluxDbPushOptions` | no push                |

`push` options: `url` (required) and either `bucket` together with `org` (name or id) for InfluxDB 2.x (`/api/v2/write`), or `db` for InfluxDB 1.x (`/write`). InfluxDB 2.x authenticates with `token` / `tokenEnv` (the API token or the name of the environment variable that holds it); InfluxDB 1.x with `username` and `password` / `passwordEnv`, sent as Basic authentication. A `bucket` without `org` is rejected before anything is written. Prefer `tokenEnv` and `passwordEnv` over literal secrets in the config file.

```js
export default defineConfig({
  plugins: {
    metrics: {
      options: {
        prometheus: {
          labels: { team: "qa" },
          pushgateway: { url: "http://pushgateway:9091", job: "allure", grouping: { instance: "ci" } },
        },
        influxdb: {
          push: { url: "http://influxdb:8086", org: "qa", bucket: "allure", tokenEnv: "INFLUXDB_TOKEN" },
        },
      },
    },
  },
});
```

## Exported metrics

Retries are not counted in any metric except `launch_retries`.

| Metric                            | Description                                                                                      |
|-----------------------------------|--------------------------------------------------------------------------------------------------|
| `launch_status_<status>`          | Number of tests per status: `failed`, `broken`, `passed`, `skipped`, `unknown`                   |
| `launch_time_duration`            | Wall-clock duration of the run: the last stop minus the first start, in milliseconds              |
| `launch_time_min_duration`        | The shortest test duration                                                                       |
| `launch_time_max_duration`        | The longest test duration                                                                        |
| `launch_time_sum_duration`        | The sum of all test durations                                                                    |
| `launch_time_start`, `launch_time_stop` | Start and stop of the run as a timestamp in milliseconds                                    |
| `launch_problems_<category>`      | Number of tests in each category from the `categories` option  |
| `launch_retries_retries`          | Number of retried attempts                                                                       |
| `launch_retries_run`              | Number of tests that were run                                                                    |
| `launch_metric_<key>`             | Averaged custom metric (`exportRunMetrics` only)                                          |

Keys are lower-cased and whitespaces are replaced with underscores. Characters Prometheus does not accept in metric names are additionally replaced with `_` in the Prometheus file. If several keys end up with the same metric name after that (for example categories `Timeouts!` and `Timeouts?`), their values are summed, because Prometheus rejects duplicated series. Label names given as an object are sanitized the same way.

> Unlike in Allure 2, a test belongs to a single category: the first one whose matchers it satisfies.

### File location

The files are written to `<output>/export/` (the same place Allure 2 used), not to the plugin directory, so existing scrapers keep working. This holds when the metrics are the only thing the report generates as well, and the `export` directory does not prevent a single report plugin (for example `awesome`) from staying in the root of `<output>`: the report keeps its `index.html` there and `export/` is placed next to it.

### File formats

Prometheus (`export/prometheusData.txt`):

```text
launch_status_passed{team="qa"} 120
launch_status_failed{team="qa"} 3
launch_time_duration{team="qa"} 45210
launch_problems_product_errors{team="qa"} 3
launch_retries_retries{team="qa"} 2
launch_retries_run{team="qa"} 123
```

InfluxDB line protocol (`export/influxDbData.txt`), the timestamp is the report generation time in nanoseconds:

```text
launch_status passed=120 1791378000000000000
launch_status failed=3 1791378000000000000
launch_time duration=45210 1791378000000000000
```

## Programmatic usage

`collectMetrics` is a pure function that turns a statistic and test results into a list of `{ name, key, value }` lines. It is exported so other consumers, for example charts, can build on the same model.
