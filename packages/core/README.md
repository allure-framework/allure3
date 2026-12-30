# Core

[<img src="https://allurereport.org/public/img/allure-report.svg" height="85px" alt="Allure Report logo" align="right" />](https://allurereport.org "Allure Report")

- Learn more about Allure Report at https://allurereport.org
- 📚 [Documentation](https://allurereport.org/docs/) – discover official documentation for Allure Report
- ❓ [Questions and Support](https://github.com/orgs/allure-framework/discussions/categories/questions-support) – get help from the team and community
- 📢 [Official announcements](https://github.com/orgs/allure-framework/discussions/categories/announcements) – be in touch with the latest updates
- 💬 [General Discussion ](https://github.com/orgs/allure-framework/discussions/categories/general-discussion) – engage in casual conversations, share insights and ideas with the community

---

## Overview

The package includes a collection of utilities which are used across all Allure packages.

## Install

Use your favorite package manager to install the package:

```shell
npm add @allurereport/core
yarn add @allurereport/core
pnpm add @allurereport/core
```

## Configuration expressions

Use `allurerc.yml` as the primary configuration file. YAML supports multiline
[CEL](https://cel.dev/) predicates wrapped in `${{ ... }}` in `hideLabels` entries,
`categories[].matchers`, and `environments.<id>.matcher`. Expressions are parsed and checked once when
resolving configuration, then evaluated synchronously during report generation.
They must return a boolean: `true` hides a label or matches a category or environment.

```yaml
hideLabels:
  - owner
  - "${{ name.startsWith('internal_') }}"
  - "${{ name.matches('^private_[0-9]+$') }}"

categories:
  - name: Timeouts
    matchers: >-
      ${{ data.status == 'failed' && has(data.message) &&
          data.message.matches('timeout') &&
          data.labels.exists(l, l.name == 'layer' && l.value == 'api') }}
```

`hideLabels` predicates receive `name`, a string. Other entries remain exact, case-sensitive label
names. Prefix a literal `${{` name with an extra `$` to escape it, for example `$${{ owner }}` matches
the exact label name `${{ owner }}`. Labels starting with `_` are always hidden.

Category predicates receive a `data` map with `status`, `flaky`, and `labels` (a list of
`{ name, value }` maps), plus optional `message`, `trace`, `duration`, `transition`, and `environment`.
Absent optional fields are omitted; use `has(data.message)` before accessing them. Numeric input
values, including duration in milliseconds, are exposed as CEL doubles. Comparisons with integer
literals work; use double literals for arithmetic, for example `data.duration / 1000.0 > 5.0`.

Matchers can be a single expression, an object, or an array mixing them.
Array entries are OR conditions; combine conditions with `&&` inside an expression. The
`categories: { rules: [...] }` form and category grouping options are also supported. Existing object
matchers, their string regex patterns, and compatibility fields `messageRegex` and `traceRegex`
retain their existing behavior. Expression strings are not interpreted inside object matcher values
or unsupported configuration fields.

### Names and titles

Display names and titles accept full `${{ ... }}` expressions with `env` and `date`:

```yaml
name: "${{ env.?REPORT_NAME.orValue('Allure Report') + ' - ' + date.isoDate }}"
plugins:
  csv:
    options:
      fields:
        - header: "${{ 'Test name - ' + date.isoDate }}"
          accessor: name
```

Supported fields:

- Top-level `name`, `environments.<id>.name`, and category `name` in either the array or `{ rules: [...] }` form.
- Awesome, Classic, Dashboard, and Allure 2: `options.reportName`.
- TestOps: `options.launchName`.
- Awesome: `options.charts[].title`; Dashboard: `options.layout[].title`.
- CSV: `options.fields[].header`.

Plugin options are evaluated only where the plugin declares expression support, including explicit
imports, custom instance IDs and participating third-party plugins. Undeclared options, filenames,
keys and IDs are not evaluated. Expression-looking values in unsupported fields produce a warning
identifying the configuration path, without including the value; those values remain literal.
Expressions must return strings; syntax, type, or evaluation failures identify the configuration
path and fail configuration resolution. Ordinary strings remain literal. There is no interpolation
inside larger strings: put the entire expression inside `${{ ... }}`.

The `--report-name` / `--name` CLI options and programmatic report-name overrides are literal strings.
They take precedence over the configured `name` without evaluating either the override or the
replaced configuration value. Report-name expressions belong in the configuration file's `name` field.

`env` contains defined process environment variables. Use CEL optional access and a fallback,
for example `${{ env.?REPORT_NAME.orValue('Allure Report') }}`, when a variable may be absent.
The fallback applies only to an absent value; an explicitly empty environment variable stays empty.
Use `has(env.NAME)` when you need to branch on whether the variable is defined.
`date` is a single UTC snapshot shared by all names in a configuration:

| Field | Value |
| --- | --- |
| `date.iso` | ISO 8601 instant, for example `2026-10-27T23:59:58.123Z` |
| `date.isoDate` | Calendar date, for example `2026-10-27` |
| `date.year`, `date.month`, `date.day` | UTC calendar numbers; month is 1–12 |
| `date.unixMs` | Milliseconds since the Unix epoch |

Environment and date values are captured once when configuration resolves, including for
`allure watch`. Existing name validation still applies: environment display names cannot contain
path-like segments.

Category names written as expressions require an explicit `id`. Keep the ID literal and stable so
changing display names do not change category identity between runs:

```yaml
categories:
  - id: infrastructure
    name: "${{ 'Infrastructure / ' + date.isoDate }}"
    matchers:
      statuses: [broken]
```

This applies to both category configuration forms: an array and `{ rules: [...] }`. Literal category
names do not require an explicit ID.

### Allure Service token

Allure Service is opt-in: without an `allureService` block, no service client is created and no
remote history is fetched, regardless of environment variables.

`allureService.accessToken` accepts a literal string or a full `${{ ... }}` expression returning
a string. The expression receives `env`, captured when configuration resolves:

```yaml
allureService:
  accessToken: "${{ has(env.REPORT_TOKEN) ? env.REPORT_TOKEN : '' }}"
  private: true
```

Use any environment variable name. The example treats `REPORT_TOKEN` as optional: when it is
missing, the expression returns an empty string and the service client remains inactive. For a
required token, use `${{ env.REPORT_TOKEN }}` directly. An unguarded missing variable, invalid
expression, or non-string result fails configuration resolution with the `allureService.accessToken`
path for every command that reads the configuration, even when it does not use the service.

Credential expression support is limited to `allureService.accessToken`; other token fields retain
their existing behavior. The TestOps plugin's `ALLURE_TOKEN` fallback is separate and is not
implicitly used by Allure Service.

A recognized token in an explicitly configured service block enables remote history retrieval even
when no plugin publishes. Uploading reports still requires a plugin's `options.publish: true`.
Service settings and upload defaults apply as usual.

### Allure TestOps launch uploads

Set `testops` at the top level to upload results alongside the configured reports. A project
with only this block still generates the default Awesome report.

```yaml
testops:
  enabled: true
  launchName: "${{ 'Nightly ' + env.BUILD_NUMBER }}"
  launchTags: [nightly]
  filter: "${{ test.status == 'failed' }}"
```

Set `ALLURE_ENDPOINT`, `ALLURE_TOKEN`, and `ALLURE_PROJECT_ID` for the destination and credentials.
With `enabled` omitted, uploads run on supported CI systems or when a positive `ALLURE_JOB_RUN_ID`
is present. To opt in locally, set `ALLURE_TESTOPS_ENABLED=true` or `CI=true` (`1` also works).
Set `enabled: true` to enable uploads locally in the configuration, or `enabled: false` to disable
them even in CI.

When `allure run --dump` writes an archive, configured TestOps uploads still run under the same
enablement rules. Set `testops.enabled: false` to disable them. Only plugins that declare
`static readonly supportsDump = true` run during dump creation. Restoring a dump does not restrict plugins.

To migrate from `plugins.testops`, move its `options` fields directly into `testops` and carry over
the descriptor's `enabled` value if present. The top-level block replaces all legacy TestOps entries,
including aliases. Projects that omit the block can keep using their existing plugin entries.
Commands that replace the project's plugins use their own selection. Agent mode includes project
uploads only with `--report config`.

#### Share one TestOps launch per CI pipeline run

By default, each enabled `allure run` without a target creates its own launch, even in the same
pipeline. To share, set the boolean `true` on **every participating job** and use the same TestOps
instance and project:

```yaml
testops:
  shareLaunchPerPipeline: true
```

Run `allure run -- npm test` in each job as usual. Parallel shards and later jobs join through
TestOps without exchanging IDs, creating dumps or running an aggregation job. A positive
`ALLURE_JOB_RUN_ID` takes priority over `launchId` / `ALLURE_LAUNCH_ID`, and either target takes
priority over sharing. Explicit targets and jobs that don't opt in keep their ordinary registration
and completion behavior.

TestOps groups workers by project, pipeline scope and execution ID. A new execution gets a new
launch even on the same commit. A retry or partial rerun that keeps the key rejoins the launch;
results aren't deduplicated across workers. The first creator supplies the launch name, tags and
optional Git context. Joining does not change them.

- GitHub Actions uses the workflow run ID, not the job or attempt. GitLab CI uses the pipeline ID
  (child pipelines with different IDs are separate). CircleCI uses the workflow ID, not the build number.
- Azure Pipelines uses the build or classic release ID within its definition. Azure detection requires
  `SYSTEM_DEFINITIONID` even for classic releases. `RELEASE_DEFINITIONID` and `RELEASE_RELEASEID`
  identify the release but do not activate Azure detection on their own.
- Bitbucket Pipelines uses the pipeline UUID, Drone the repository build number, and Jenkins the
  build number of the full Pipeline job, not an upstream build shared with downstream jobs.
- AWS CodeBuild uses the build GUID for standalone builds. A batch needs the parent `build-batch/`
  ARN or a shared execution override. For CodePipeline, supply the enclosing execution ID through
  `ALLURE_JOB_RUN_UID` even for batch actions.

`ALLURE_JOB_UID` overrides the pipeline scope and `ALLURE_JOB_RUN_UID` overrides the execution ID.
Supply consistent, unique values; these overrides don't enable sharing. When uploading, `allure run`
falls back to a separate launch with a warning if it runs locally or either ID is missing, blank or `_`.
Once sharing is selected, failed admission does not create a replacement launch.

Each worker uploads its own results and failed quality gates, not a workflow-wide gate evaluation.
It flushes its uploads but never stops the shared job run, polls for completion or closes the launch.

By default a worker can reopen a closed launch after verifying the project, job, run and launch.
Reopening cannot reset a terminal run. Set `reopenClosedLaunch: false` to respect manual closure.

#### Generate a report without uploading results again

With `shareLaunchPerPipeline: true`, keep TestOps enabled in the report job. Both `allure generate`
and `allure gitlab` use the same pipeline identity as the workers to find the existing launch. They
build the TestOps summary from local results and link it to that launch. Neither command uploads
results or changes anything in TestOps. This also applies to `allure generate --dump 'shard-*.zip'`.

An explicit `launchId` or `ALLURE_LAUNCH_ID` supplies the link directly. A positive `ALLURE_JOB_RUN_ID`
takes precedence but cannot be resolved by this read-only lookup. If the launch cannot be resolved,
Allure warns and continues generating the report without the TestOps summary.

With sharing omitted or set to `false`, both commands can upload results, including those restored
from dumps. Set `testops: { enabled: false }` on the report job to skip TestOps entirely.

#### Stop a TestOps job run

After **all workers for a run** finish, report their outcome, not the cleanup job's own status.
`allure testops stop-run` needs no result files, upload opt-in or sharing configuration. Supply
`testops.endpoint`, `testops.accessToken` and `testops.projectId` in the configuration (use
`--config` / `-c` for a custom path), or set `ALLURE_ENDPOINT`, `ALLURE_TOKEN` and `ALLURE_PROJECT_ID`.
If any of these settings are missing, the command warns about each missing setting and exits
with code 0 without contacting TestOps.

The command selects one existing run in this order:

```sh
allure testops stop-run --job-run-id 456 --status passed
ALLURE_JOB_RUN_ID=456 allure testops stop-run --status failed
# Without a numeric ID, use the same CI pipeline identity and UID overrides as the workers.
allure testops stop-run --status cancelled
```

A launch ID cannot select a run. Invalid IDs and missing runs are errors. Reporting a failed
or cancelled outcome successfully exits with code 0. Retrying does not change a terminal status.
Use `passed`, `failed`, `cancelled` or `unknown`; aliases are `success`, `failure`, `canceled` and
`skipped`, respectively.

For example, in GitHub Actions, after installing the CLI and setting the credentials:

```yaml
cleanup:
  needs: tests
  if: always()
  runs-on: ubuntu-latest
  steps:
    - run: allure testops stop-run --status "${{ needs.tests.result }}"
```

Normally leave launch closure to TestOps. **Closing can interrupt other runs in the launch.**
Only request it after **all contributors to the entire launch** finish:

```sh
allure testops stop-run --job-run-id 456 --status passed --close-launch
```

“Closure requested” means TestOps accepted the request, not that processing has finished.
If closure fails after the run stops, the command reports that partial success and exits nonzero.

#### TestOps options

Explicit configuration takes precedence over the environment variables in the table.

| Option | Purpose and default | Environment fallback |
| --- | --- | --- |
| `enabled` | Boolean. Omit to use CI and environment activation as described above. | |
| `endpoint` | TestOps instance URL. Required for uploads. | `ALLURE_ENDPOINT` |
| `accessToken` | TestOps API access token. Required for uploads. | `ALLURE_TOKEN` |
| `projectId` | Destination project ID as a string. Required for uploads. | `ALLURE_PROJECT_ID` |
| `launchName` | Name for a new launch, as a string or name expression. In CI, defaults to the PR/MR title, then the pipeline name, then `<ci> run <id>` (pipeline ID or job run ID). Local runs and runs without usable metadata default to `Allure Report`. | `ALLURE_LAUNCH_NAME` |
| `launchTags` | Array of tag names for a new launch. Defaults to an empty array. | `ALLURE_LAUNCH_TAGS` (comma-separated) |
| `launchId` | Positive integer ID of an existing launch to use when running outside a TestOps job run. | `ALLURE_LAUNCH_ID` |
| `filter` | Select test results with a boolean CEL expression or a JavaScript predicate. Defaults to all results. | |
| `shareLaunchPerPipeline` | Share one launch per CI execution with `allure run`. `allure generate` and `allure gitlab` link to it without uploading. Defaults to `false`. | |
| `autocloseLaunch` | Close after successful standalone uploads; only a creation hint for shared launches. Defaults to `true`. | |
| `reopenClosedLaunch` | Reopen a closed launch to continue uploading. Defaults to `true` for shared workers, otherwise `false`. | `ALLURE_REOPEN_CLOSED_LAUNCH` |
| `gitFlow` | Collect Git metadata for history linking on CI. Defaults to `false`. | `ALLURE_GIT_FLOW` |
| `ancestorLimit` | Maximum number of first-parent ancestors for Git history linking. Defaults to `100`. | `ALLURE_GIT_ANCESTOR_LIMIT` |
| `limit` | Number of test results whose attachments and fixtures can upload concurrently, from `1` to `5`. Defaults to `1`. | |
| `uploadRateLimit` | Set `windowMs` and optional `maxRequestsPerWindow`, `maxFilesPerWindow`, and `maxBytesPerWindow`. Defaults to 20 requests, 1,000 files, and 1 GiB per second. Set to `false` to disable pacing. | |

#### TestOps session environment variables

Allure TestOps displays session variables whose keys match the project's environment variable schema.
Matching is case-sensitive. For example, define `browser` in both the schema and the report configuration.

When the same key appears in multiple sources, later entries in this list take precedence.

1. Process environment variables, including values supplied by CI.
2. Report-level `variables`.
3. The `variables` of the matching entry in `environments`.

Configuration values can be strings, numbers or booleans. Blank strings, unset values and other
types leave the previous value in effect.

```js
import { defineConfig } from "allure";

export default defineConfig({
  variables: {
    Stand: process.env.STAND ?? "staging",
  },
  environments: {
    chrome: {
      matcher: ({ labels }) => labels.some(({ name, value }) => name === "browser" && value === "chrome"),
      variables: { browser: "chrome" },
    },
    firefox: {
      matcher: ({ labels }) => labels.some(({ name, value }) => name === "browser" && value === "firefox"),
      variables: { browser: "firefox" },
    },
  },
  testops: {},
});
```

Each environment with its own `variables` gets a separate upload session, reused for that environment
throughout the run. Other results, global attachments and errors use the base upload session.

When generating from several dumps, report-level variables apply to every result and the last dump
wins for shared keys. Put values that vary across matrix jobs, such as the browser, in the matching
environment's `variables` in the configuration used to generate the report.

TestOps includes environment variables in test identity. Adding a schema-matched variable to a result
starts a new history for that identity.

### Environment matching

Environment predicates receive `labels`, a list of `{ name, value }` maps. Match each name and value
on the same label to keep the conditions correlated. Repeated labels are preserved, not flattened;
for example, a test with `os=linux` and both `browser=firefox` and `browser=chrome` matches this rule:

```yaml
allowedEnvironments:
  - firefox_linux
environments:
  firefox_linux:
    name: Firefox on Linux
    variables:
      browser: Firefox
    matcher: >-
      ${{ labels.exists(l, l.name == 'browser' && l.value == 'firefox') &&
          labels.exists(l, l.name == 'os' && l.value == 'linux') }}
```

Matching uses the first matching environment in configuration order; no match falls back to
`default`. A forced top-level `environment` continues to take precedence over label matching.
Environment IDs, display names, variables, and `allowedEnvironments` retain their existing
normalization and validation. The predicate receives only label names and values, not descriptor
variables or process environment variables. Missing labels are supplied as an empty list.

Environment expressions must return a boolean. Invalid expressions and evaluation failures throw
with their configuration path; they do not fall through to another environment or `default`.

### Plugin options

Built-in plugin callback options accept CEL expressions wrapped in `${{ ... }}`:

| Plugin | Option | Context | Result |
| --- | --- | --- | --- |
| Awesome, Classic, Dashboard, CSV, Log, TestOps | `filter` | `test`, `env` | Boolean |
| Log | `qualityGateFilter` | `result`, `env` | Boolean |
| CSV | `fields[].accessor` | `test`, `env` | String or `null` |
| CSV | `sort` | `a`, `b`, `env` | Finite number |

`test`, `a`, and `b` are test-result data. `result` is a quality-gate result with fields such as
`key`, `status`, `source`, and `details`; values such as `actual` and `message` are nested under
`details`. `env` contains defined
process environment variables captured during configuration resolution; later environment changes
do not affect these expressions. Optional fields should be guarded with `has(...)`. Expressions
read the supplied test and quality-gate data directly.

```yaml
plugins:
  csv:
    options:
      filter: >-
        ${{ !has(env.ALLURE_EXPORT_STATUS) || test.status == env.ALLURE_EXPORT_STATUS }}
      fields:
        - header: Name
          accessor: name
        - header: Duration
          accessor: "${{ has(test.duration) ? dyn(string(test.duration) + ' ms') : null }}"
        - header: Error
          accessor: "${{ has(test.error) && has(test.error.message) ? test.error.message : null }}"
      sort: >-
        ${{ has(a.duration) && has(b.duration)
            ? a.duration - b.duration
            : (has(a.duration) ? -1.0 : (has(b.duration) ? 1.0 : 0.0)) }}
  log:
    options:
      filter: "${{ test.status == 'failed' }}"
      qualityGateFilter: '${{ result.status == "failed" }}'
```

CSV property-name accessors such as `name` stay literal. Use CEL for nested paths or computed
values, and convert numbers explicitly with `string(...)` for cells. `null` produces an empty
cell; CSV quoting and escaping are handled by the plugin. Comparators receive `a` and `b` and
return a negative number, zero, or a positive number. CEL integers are converted to JavaScript
numbers only when safely representable; non-finite results and other result types are rejected.
The example uses CEL's `dyn(...)` cast to allow a string-or-null result, leaves missing duration cells
empty, and sorts untimed results last. Omitting `sort` keeps the plugin's default ordering.

Expressions are compiled once before plugin construction and run synchronously. Syntax, evaluation,
and result-type errors include the option's configuration path and fail the affected operation,
like a thrown callback, rather than silently excluding tests. These options do not accept inline
JavaScript bodies. Native JavaScript callbacks remain available in JavaScript configuration.

Normalization follows the loaded constructor's optional `configExpressions` declarations, not its
package name or configured key. Multiple instances can declare different expressions:

```yaml
plugins:
  failures:
    import: '@allurereport/plugin-csv'
    options:
      filter: "${{ test.status == 'failed' }}"
  successes:
    import: '@allurereport/plugin-csv'
    options:
      filter: "${{ test.status == 'passed' }}"
```

Third-party plugins opt in using the [plugin metadata contract](../plugin-api/README.md#configuration-expressions).
Shared kinds cover names and predicates; plugins own custom resolver functions, including CSV's
accessor and comparator handling. Custom resolvers receive the configured string, its path and
captured environment variables. Only declared fields are interpreted. Plugins without metadata,
undeclared fields, literal names and property accessors, and native callbacks retain their values.
Errors identify the actual configured instance and field, such as `plugins["failures"].options.filter`.

Log result filtering controls displayed quality-gate outcomes, not their success or exit status;
test filters likewise select plugin output without changing the underlying results.

### Plugin names and titles

Plugin name expressions receive `env` and `date` and must return strings:

| Plugin | Options |
| --- | --- |
| Awesome, Classic, Dashboard, Allure 2 | `reportName` |
| Awesome | `charts[].title` |
| Dashboard | `layout[].title` |
| CSV | `fields[].header` |
| TestOps | `launchName` |

`env` contains defined process environment variables. `date` captures one UTC instant with `iso`,
`isoDate`, `year`, `month`, `day` and `unixMs`. All plugin names share that captured context.
Ordinary names remain literal; missing environment variables should be guarded with `has(...)`.

```yaml
plugins:
  awesome:
    options:
      reportName: "${{ 'Nightly ' + date.isoDate }}"
```

### Quality gates

Quality-gate configuration supports CEL filters, messages, and computed values in YAML and JSON.
Static `use` entries select built-in rules and override their messages; they do not reference modules,
exports, or external rule files. Custom validators use native functions in JavaScript configuration files.

```yaml
qualityGate:
  enabled: "${{ has(env.CI) && env.CI != '' }}"
  rules:
    - id: critical
      maxFailures: >-
        ${{ has(env.MAX_FAILURES) ? int(env.MAX_FAILURES) : 0 }}
      fastFail: true
      filter: >-
        ${{ test.labels.exists(l,
          l.name == 'severity' && l.value == 'critical') }}
    - minTestsCount: 100
  use:
    - rule: maxFailures
      message: "${{ 'Critical failures: ' + string(actual) }}"
      successMessage: 'No unexpected critical failures'
    - minTestsCount
```

When `use` is omitted, all built-in rules are available. Supplying `use` replaces that registry, so
include every rule referenced by `rules`, including built-ins. An empty list registers no rules.
Missing implementations fail configuration loading with the offending rule's path.

`rules[].filter` receives the full test result as `test`, plus `env`, the same configuration-time
environment snapshot used by enablement and expected-value expressions. Filters
must return a boolean; guard missing fields and variables with `has(...)`. For example:

```yaml
filter: >-
  ${{ has(env.COMPONENT) && test.labels.exists(l,
    l.name == 'component' && l.value == env.COMPONENT) }}
```

Retries, ignored failures, ruleset order, `fastFail`, live-test deduplication, and final recomputation
retain their existing behavior.

`enabled` accepts a literal boolean or a boolean CEL expression; it defaults to `true`. `false`
skips the gate's rule resolution. Expected rule values, including leaves inside arrays or
objects, may use CEL expressions. Enablement and expected-value expressions run once during config
resolution against `env`, a snapshot of defined process environment variables. Missing variables are
absent, not empty strings; guard access with `has(env.NAME)` and convert strings explicitly with
`int(...)` or `double(...)`. `id` accepts a literal string and `fastFail` a literal boolean; filters
are evaluated per test. Unmarked strings stay literal.

When `enabled` is `false`, `allure quality-gate` prints a skip notice and exits successfully without
reading test results or evaluating rules. Explicit CLI thresholds override the configured gate and
still run validation. A missing quality-gate configuration remains an error.

To combine text and numbers in a rule's expected value, write a YAML object and put expressions on
individual fields. A single CEL object expression cannot mix text and numeric values. For example,
this keeps the metric name as text and reads its numeric threshold from `MAX_DURATION_MS`, defaulting
to `1000` when the variable is absent:

```yaml
qualityGate:
  rules:
    - metricMax:
        key: duration
        value: "${{ has(env.MAX_DURATION_MS) ? double(env.MAX_DURATION_MS) : 1000.0 }}"
```

Computed expected values must be JSON-compatible, with finite numbers and lossless conversion of CEL integers to JavaScript numbers. Built-in
values must also match the rule's expected domain: counts/duration are nonnegative numbers, success
rate is a ratio between 0 and 1 (for example, `0.9` means 90%), `newTests` is boolean, environment
rules use strings/lists of strings, and metric rules use a metric descriptor with a numeric `value`.
Custom rules accept JSON-compatible
expected structures. Existing literal values and native JavaScript callbacks retain their contracts.

Omitting `use` retains the default built-ins. Supplying `use` selects exactly those rules; include
built-in names such as `maxFailures` explicitly alongside custom definitions. An object with a known
built-in `rule` may override `message` or `successMessage` without repeating its validator. Custom
rules require a name, validator, and failure message. Plain message strings are literal; marked CEL
messages must return strings. Message expressions receive only `expected` and `actual`, not mutable
state, test batches, or `env`.

#### Custom validators in JavaScript configuration

Use a `.mjs`, `.cjs`, or `.js` configuration file for custom validation. `validate` must be a function;
async callbacks and the existing state API remain available. For example, `allurerc.mjs` can define
an exact test-count rule:

```js
export default {
  qualityGate: {
    rules: [{ count: 100 }],
    use: [{
      rule: 'count',
      message: ({ expected, actual }) => `Expected ${expected}, got ${actual}`,
      validate: async ({ trs, expected, state }) => {
        const actual = Number(state.getResult() ?? 0) + trs.length;
        state.setResult(actual, []);
        return { success: actual === expected, actual, testResults: [] };
      },
    }],
  },
};
```

Callbacks retain their existing payload and lifecycle, including `metrics`, `previousHistory`, and
`environment`. Allure owns rule isolation, processed-test deduplication, and related ID accumulation.
A final full-snapshot evaluation starts with fresh state.

Built-in messages are inherited only when the built-in validator is inherited. A custom validator
requires its own failure message. If its success message is omitted, the engine uses its generic
success message.

#### Quality-gate errors and data

Quality-gate expression syntax/type errors fail configuration loading. Evaluation errors in filters,
computed values, and messages throw with a configuration-path diagnostic. Native validator callbacks
retain their existing exception behavior. CLI threshold flags still replace configured gate rules
and custom definitions; configuration is resolved before that replacement, so invalid enabled
configuration is still an error.

Computed expected values must be JSON-compatible: non-finite numbers, cycles, and non-plain data
are rejected.

### Regular expressions and escaping

Use the built-in `value.matches(pattern)` function. The pinned `@marcbachmann/cel-js` evaluator uses
Node.js `RegExp` without flags; matching is case-sensitive and searches anywhere unless anchored
with `^` and `$`. No extra flags argument or regex helper is registered.

Use YAML folded blocks (`>-`) for multiline predicates. Backslashes still need escaping inside CEL
strings, but folded blocks add no YAML escaping layer. This predicate matches `internal_42`:

```yaml
hideLabels:
  - >-
    ${{ name.startsWith('internal_') &&
        name.matches('^internal_\\d+$') }}
```

### Errors

Expressions must be wrapped in `${{ ... }}`. Missing or incomplete wrappers, invalid CEL, and
statically incompatible result types fail configuration loading with the configuration path.
Evaluation failures and dynamically incompatible result types also throw with that path. Only a
boolean `false` is a normal predicate non-match; errors do not fall through to other matchers.
Guard optional fields explicitly, for example `has(data.message) && data.message.contains('timeout')`.

Matching predicates read the supplied context directly, using their documented variables and CEL's
registered built-in functions.
