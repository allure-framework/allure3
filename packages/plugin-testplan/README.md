# Testplan Plugin

[<img src="https://allurereport.org/public/img/allure-report.svg" height="85px" alt="Allure Report logo" align="right" />](https://allurereport.org "Allure Report")

- Learn more about Allure Report at https://allurereport.org
- 📚 [Documentation](https://allurereport.org/docs/) – discover official documentation for Allure Report
- ❓ [Questions and Support](https://github.com/orgs/allure-framework/discussions/categories/questions-support) – get help from the team and community
- 📢 [Official announcements](https://github.com/orgs/allure-framework/discussions/categories/announcements) – be in touch with the latest updates
- 💬 [General Discussion ](https://github.com/orgs/allure-framework/discussions/categories/general-discussion) – engage in casual conversations, share insights and ideas with the community

---

## Overview

The plugin generates Allure Testplan file which can be used by Allure integrations to define which tests should be executed.

## Generated format

By default, generated plans retain version `"1.0"` and contain both `tests` and `excludedTests` arrays:

```json
{
  "version": "1.0",
  "tests": [
    { "id": "42", "selector": "suite#mutedFailure" },
    { "selector": "suite#regularFailure" }
  ],
  "excludedTests": [
    { "id": "42", "selector": "suite#mutedFailure" },
    { "selector": "suite#mutedPassed" }
  ]
}
```

- `tests` follows the configured `filter`, which selects failed and broken results by default.
- `excludedTests` includes all results whose boolean `muted` flag is `true`, regardless of their status or the configured filter. A muted resolution without that flag does not qualify.
- Entries use an optional `id` from the `ALLURE_ID` label and an optional `selector` from `runSelector`, falling back to `fullName`. Results without either identifier are omitted.
- Overlap is intentional: a muted failed result can appear in both lists.
- Either array can be empty, but both keys are always present. A muted-only plan has `tests: []`.
- Generation is skipped only when neither collection has candidate results, before mapping identifiers.

The `allure testplan` command writes this format to `./testplan.json` by default. Use `--output` to specify a relative or absolute file path. If generation is skipped, the command leaves any existing plan unchanged.

The test runner must support `excludedTests` to apply the exclusions.

## Muted-only generation

Run `allure testplan ./allure-results --muted-only` to generate a plan containing only muted tests.

```json
{
  "version": "1.0",
  "tests": [],
  "excludedTests": [{ "selector": "suite#mutedPassed" }]
}
```

In this mode, `tests` is empty. The plugin selects results with `muted: true` for `excludedTests`, regardless of status or the configured `filter`. If no results are muted, generation is skipped. Set `mutedOnly: true` in the plugin configuration for the same behavior.

## Install

Use your favorite package manager to install the package:

```shell
npm add @allurereport/plugin-testplan
yarn add @allurereport/plugin-testplan
pnpm add @allurereport/plugin-testplan
```

Then, add the plugin to the Allure configuration file:

```diff
import { defineConfig } from "allure";

export default defineConfig({
  name: "Allure Report",
  output: "./allure-report",
  historyPath: "./history.jsonl",
  plugins: {
+    testplan: {
+      options: {
+      },
+    },
  },
});
```

## Options

The plugin accepts the following options:

| Option     | Description                                                            | Type                              | Default                                    |
|------------|------------------------------------------------------------------------|-----------------------------------|--------------------------------------------|
| `mutedOnly` | Write `tests: []` and the muted list in `excludedTests`. Skip generation if no results are muted. | `boolean` | `false` |
| `fileName` | Testplan filename                                                      | `string`                          | `testplan.json`                            |
| `filter`   | Function that selects results for `tests`; does not affect `excludedTests` | `(result: TestResult) => boolean` | Failed and broken results |
