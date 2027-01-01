# Allure 3

**Allure 3** is the next evolution of the Allure reporting framework, rebuilt from the ground up with a new architecture and expanded capabilities. Unlike its predecessor, **Allure 2**, this version is developed in **TypeScript** and introduces a modular plugin system for greater flexibility. A key addition is the **Awesome** plugin, which delivers an enhanced UI for better report visualization.

The **Allure 3 CLI** provides a comprehensive suite of commands designed to streamline the generation, serving, and management of test reports.

[<img src="https://allurereport.org/public/img/allure-report.svg" height="85px" alt="Allure Report logo" align="right" />](https://allurereport.org "Allure Report")

- Learn more about Allure Report at https://allurereport.org
- 📚 [Documentation](https://allurereport.org/docs/) – discover official documentation for Allure Report
- ❓ [Questions and Support](https://github.com/orgs/allure-framework/discussions/categories/questions-support) – get help from the team and community
- 📢 [Official annoucements](https://github.com/orgs/allure-framework/discussions/categories/announcements) – be in touch with the latest updates
- 💬 [General Discussion ](https://github.com/orgs/allure-framework/discussions/categories/general-discussion) – engage in casual conversations, share insights and ideas with the community

## Key Features

Allure 3 introduces several notable improvements. The framework has been entirely rewritten in **TypeScript**, making it more extensible and easier to maintain. Its **plugin system** allows you to customize and extend reporting functionality to fit your specific needs. Configuration has been simplified with a **single file** managing all report settings, making it more convenient to handle multiple reports.

One of the standout features is **real-time reporting**, which lets you view live updates during test execution using the `watch` command. The report interface itself has been redesigned to enhance usability and clarity. Moreover, Allure 3 maintains **compatibility with the entire Allure ecosystem**, supporting all major test frameworks.

## Installation

Allure requires Node.js 22.18.0 or later. For the `JSON.parse()` security fix, Node.js 26 users need at least 26.15.1 and Node.js 27 alpha users need at least 27.0.0-alpha.0.4.0. [Node.js security advisory](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability)

To install Allure 3 globally, you can use [`npm`](https://docs.npmjs.com/downloading-and-installing-packages-globally). Simply run:

```bash
npm install -g allure
```

However, we recommend using `npx` for running Allure commands without needing a global installation:

```bash
npx allure run -- <test_command>
```

This approach ensures you always use the latest version without managing global dependencies.

## Commands

### Running Tests and Generating Reports

Running tests and generating a report with Allure 3 is straightforward. Using the `run` command, you can execute your test suite and automatically generate a report:

```bash
npx allure run -- <test_command>
```

For example, if you're using `npm` as your test runner, the command would be:

```bash
npx allure run -- npm test
```

To hide specific labels use `--hide-labels` option:

```bash
npx allure run --hide-labels=owner --hide-labels=tag -- npm test
```

To successfully generate a report, ensure that your test setup outputs results into an `allure-results` directory. With `allure run` / `allure agent` / empty `allure watch`, directories named `allure-results` are discovered dynamically (name-based watcher). With one-shot commands such as `allure generate`, an empty CLI and unset `config.resultsDir` default to the `./**/allure-results` glob. Quote globs in the shell so they are not expanded early.

You can also set `resultsDir` in the Allure config (`string | string[]`) or pass `--results-dir` on `run` / `agent`:

```bash
npx allure run --open --results-dir './artifacts/**/allure-results' -- npm test
```

Repeat `--results-dir` for multiple patterns. CLI overrides `config.resultsDir`.

After the tests complete, the report is generated automatically. Existing results from previous runs are ignored, as Allure 3 focuses solely on new data to ensure accurate and up-to-date reporting.

Allure operational messages use scoped prefixes such as `[AllureRun]:`, `[QualityGate]:`, and `[AllureRerun]:`.
Set `ALLURE_LOG_LEVEL=debug` to include details such as selected tests and temporary test plan paths. Allure ignores
the generic `LOG_LEVEL` environment variable. Use `--silent` to hide the nested test process output while keeping
Allure lifecycle messages visible.

### Verbosity flags

`-v/--verbose` and `-q/--quiet` are global flags accepted by every command (place them before `--` in `allure run`;
everything after `--` is passed to your test command untouched).

| Flag              | Allure log level                   | `allure run` test process output |
| ----------------- | ---------------------------------- | -------------------------------- |
| _(none)_          | `ALLURE_LOG_LEVEL`, default `info` | printed                          |
| `--verbose`, `-v` | `verbose`                          | printed                          |
| `--quiet`, `-q`   | `error` (errors only)              | hidden, same as `--silent`       |

- The flags override `ALLURE_LOG_LEVEL`. `--verbose` and `--quiet` cannot be combined.
- `--quiet` implies `--silent`. Logs are still collected into the report unless `--ignore-logs` is set.
- `--silent` and `--ignore-logs` keep their meaning and are independent of `--verbose`.
- A lone `allure -v` still prints the version.

### Running Tests In Agent Mode

When you need agent-friendly markdown output for review, debugging, or scope validation, use the `agent` command:

```bash
npx allure agent -- <test_command>
```

For example:

```bash
npx allure agent -- npm test
```

To analyze existing Allure results or dump archives downloaded from CI without
rerunning tests, use `agent inspect`:

```bash
npx allure agent inspect path/to/allure-results
npx allure agent inspect --dump allure-results-linux.zip --dump allure-results-macos.zip
npx allure agent inspect --config ./allurerc.mjs --output ./agent-output path/to/allure-results
```

`agent inspect` accepts the same result inputs and configuration-style options as
`allure generate`, including result directory globs, `--dump`, `--config`,
`--cwd`, `--report-name`, `--history-limit`, and `--hide-labels`. Its `--output`
option writes the agentic output directory.

`allure agent` and `allure agent inspect` use `--report auto` by default. This writes the agent-readable artifacts and, when the stored visible result count is 1000 or fewer, also writes a single-file Awesome report at `awesome/index.html` inside the agent output directory. Runs above that threshold skip the human report to avoid excessive output, and the status is recorded in `index.md`, `manifest/run.json`, and `manifest/human-report.json`.

Use `--report off` for agent-only artifacts, `--report awesome` to force the single-file Awesome report regardless of result count, or `--report config` to force the configured non-agent report plugins inside the agent output directory. Configured presentation or export plugins such as Dashboard or Allure TestOps are otherwise ignored for agent runs.

If you need the human-readable report from the most recent agent run, first run `npx allure agent latest` when the output directory is unknown. Then check `<output>/manifest/human-report.json`; when its status is `generated`, open `<output>/<path>` from that manifest, usually `<output>/awesome/index.html`.

`allure agent` creates a fresh output directory automatically, accepts compact inline expectations such as `--goal`, `--expect-tests`, `--expect-test`, `--expect-label`, and `--expect-step-containing`, and can still load an expectations file with `--expectations` when needed.

Agents and setup tools can inspect the local structured capability contract without scraping help text:

```bash
npx allure agent capabilities --json
```

After a run, agents can query the output directory without manually reading every manifest:

```bash
npx allure agent query --latest summary
npx allure agent query --latest tests --status failed
npx allure agent query --from ./agent-output findings --severity high
```

### Generating GitHub Actions Jobs

Print GitHub Actions jobs that run your tests once per environment and build a single Allure report from all of them:

```bash
npx allure gh-workflow --env foo --env bar --env baz -- npm test
```

Paste the output under `jobs:` in a workflow file and fill in the `TODO` steps (runtime setup and dependencies). The output has two jobs:

- `test` runs `allure run --environment=<id> --dump=allure-results-<id> -- <test command>` for every environment in a matrix and uploads `allure-results-<id>.zip` as an artifact;
- `report` downloads all `allure-results-*` artifacts and runs `allure generate --dump="allure-results-*/*.zip"`.

The environment id, the dump file, the artifact name and the download pattern have to agree with each other; the command keeps them consistent.

Environments come from `--env` (repeatable, no config needed). Without `--env`, the ids declared under `environments` in your Allure config are used (integer-like ids come first, as JavaScript orders object keys). Pass the test command after `--` (default: `npm test`); `--config` is also added to the generated `allure` commands. The versions of the GitHub actions in the output are examples, pin the ones you use. Errors are written to stderr with a non-zero exit code, while command-line syntax errors are reported by the CLI parser on stdout.

### Generating Reports Manually

If you already have test results and wish to generate a report manually, use the `generate` command:

```bash
npx allure generate <resultsDir>
```

By default, this command produces an **Allure 3 Awesome** report. You can customize output settings, such as the destination directory, through the configuration file. If you prefer a **Classic** or **Allure 2-style** report, or need to disable certain plugins, these adjustments can also be made via configuration.

#### Distinguishing quality gate failures from generation errors

By default, both an unsuccessful report generation and a failed configured quality gate return exit code 1.
To distinguish them without weakening gate enforcement, opt in to a separate quality gate exit code:

```bash
npx allure generate <resultsDir> --distinct-quality-gate-exit-code
```

| Exit code | Meaning with the option |
| --------- | ----------------------- |
| 0 | Generation succeeded and the configured gate passed, or no gate was evaluated |
| 1 | Generation or another operational step failed |
| 2 | Generation succeeded but the evaluated quality gate failed |

Exit code 2 remains a nonzero status. The report or dump retains gate results,
and the option does not change gate evaluation or the behavior of other commands.
CI pipelines should treat code 2 separately only when publishing gate evidence;
never ignore other nonzero statuses.

### Viewing Reports

To view a previously generated report locally, the `open` command serves it in your default browser:

```bash
npx allure open <reportDir>
```

When `<reportDir>` is omitted, Allure 3 uses the configured output directory, falling back to `allure-report` when no output is configured. To open the Awesome report directly, point to the nested directory:

```bash
npx allure open allure-report/awesome
```

If the provided directory doesn't contain previously generated report, it will be treated as a source of results, and a new report will be generated on the fly and opened in the browser.

To stop serving the report, press CTRL+C.

#### Serving a report without opening

Use the `serve` command to start a local report server without opening a browser:

```bash
npx allure serve <reportDir>
```

Like `open`, this command uses the configured output directory when `<reportDir>` is omitted and generates a report on the fly when given test results. Open the URL printed in the console to view the report.

Use `--host` and `--port` to control the interfaces and port to listen:

```bash
npx allure serve --port 8080 --host 127.0.0.1
```

Press CTRL+C to stop serving.

### Real-time Report Monitoring

When you need to monitor test execution live, the `watch` command provides dynamic report updates. It continuously monitors the specified results directory for changes and refreshes the report automatically:

```bash
npx allure watch <allureResultsDir>
```

This command is ideal for iterative development and debugging, allowing you to see immediate feedback as you modify and rerun tests. The browser tab updates seamlessly whenever new results are detected.

### Command-line Options

The Allure CLI includes several helpful global options. Use `--help` to explore available commands or get detailed usage information for a specific command:

```bash
npx allure run --help
npx allure agent capabilities --json
npx allure agent --help
npx allure watch --help
```

To check your installed version of Allure 3, use:

```bash
npx allure --version
```

For direct interactive CLI invocations, Allure checks the npm registry for a newer version alongside the command.
Each eligible invocation makes one request with a one-second timeout; no update state is stored on disk. Missing
package metadata and network errors are silently ignored. The check is skipped for `allure agent`, help and version
output, quiet mode, CI, non-interactive terminals, and invocations through npm or Yarn. Disable it with `--no-update-notifier`
(for example, `allure --no-update-notifier generate ./allure-results`), or set `NO_UPDATE_NOTIFIER` for the environment.
Numbered prerelease versions (such as `3.21.0-beta.2`) check their matching npm dist-tag instead of the stable `latest`
tag. Unrecognized version formats are silently skipped.

## Configuration

Allure 3 uses an `allurerc.ts`, `allurerc.mts`, `allurerc.cts`, `allurerc.mjs`, or `allurerc.js` configuration file to manage report settings, including the report name, output directory, and plugin options.

> [!TIP]
> We recommend using the **Awesome** plugin for the best experience.
> Support for Classic and Allure 2-style reports is currently experimental.

### Example Configuration File

Node resolves `import { defineConfig } from "allure"` relative to the configuration file. If you run a global CLI and see duplicate history entries or file conflicts, update the project’s `allure` dependency. Older versions can start a second CLI when imported.

```js
import { defineConfig } from "allure";

export default defineConfig({
  name: "Allure Report Example",
  output: "./out/allure-report",
  hideLabels: ["owner", /^_/],
  plugins: {
    awesome: {
      options: {
        singleFile: true,
        reportLanguage: "en",
      },
    },
  },
});
```

In this example, the generated report is named _Allure Report Example_ and saved to the `./out/allure-report` directory. The **Awesome** plugin is enabled with options to produce a single-file HTML report in English.

### TypeScript Configuration File

TypeScript configuration files are loaded with Node.js native type stripping, so you don't need to precompile them or install `tsx` or `ts-node`. This requires Node.js 22.18+ and erasable TypeScript syntax only.

```ts
import type { AllureConfig } from "allure";

export default {
  name: "Allure Report Example",
  output: "./out/allure-report",
} satisfies AllureConfig;
```

For editor type checking, make sure the `allure` package is available to your project, for example as a local dev dependency. If you run Allure only as a global CLI, you can still use a TypeScript config without importing from `allure`.

### Configuration Options

The configuration file allows you to fine-tune report generation. Key options include:

- **`name`**: Specifies the report’s display name.
- **`output`**: Defines the directory where the report will be saved.
- **`resultsDir`** _(`string | string[]`)_: Glob patterns or paths used when reading Allure results directories. For one-shot commands, CLI positionals override this value. For `allure run` / `allure agent`, use repeated `--results-dir` (same override priority). When both CLI and `resultsDir` are empty, one-shot commands (`generate`, etc.) use `./**/allure-results`, while live commands (`run`, `agent`, empty `watch`) use name-based discovery of directories named `allure-results`. Quote globs in the shell.
- **`hideLabels`** _(`(string | RegExp)[]`)_: Hides matching labels by name in report data. Currently, only Allure Awesome report respects the option. Labels with names starting with `_` are hidden by default.
- **`plugins`**: Enables and configures plugins, with each supporting various options.

### Awesome Plugin Options

The **Awesome** plugin offers several customizable options:

- **`singleFile`** _(boolean)_: If set to `true`, generates the report as a single standalone HTML file.
- **`reportName`** _(string)_: Overrides the default report name.
- **`open`** _(boolean)_: Automatically opens the report after generation if enabled.
- **`reportLanguage`** _(string)_: Sets the UI language of the report. Supported languages include:

  `az`, `br`, `de`, `en`, `es`, `fr`, `he`, `ja`, `kr`, `nl`, `pl`, `ru`, `sv`, `tr`, `zh`.

For example, setting `"reportLanguage": "fr"` will render the report interface in French.

### Declarative configuration format

You can also use `allurerc.json`, `allurerc.yaml`, or `allurerc.yml` files as a declarative way to configure Allure 3.

> [!TIP]
> Some configuration options accept CEL expressions. See the [CEL expressions documentation](https://allurereport.org/docs/v3/configure-expressions/) for supported options.
> For features that require code, such as category matchers written as functions, use `allurerc.ts`, `allurerc.mts`, `allurerc.cts`, `allurerc.mjs`, or `allurerc.js`.

## Troubleshooting

### `allure run` or `allure agent` hangs

Allure waits for all processes started by the command to finish before completing the run:

- **On Linux and macOS:** Allure starts the command in a new process group and waits
  until every process in that group exits.
- **On Windows:** Allure places the command and its descendants in a Windows job
  object, which tracks them together. The run completes when the job is empty.

A background process left running by your test command can keep Allure waiting even
after the tests have finished. Set `ALLURE_LOG_LEVEL=debug` and rerun the command to
identify processes keeping the group or job alive. After the root process exits, diagnostic
messages list remaining processes, including their IDs and command lines where available.
Check that your test command shuts down any background workers or servers it starts.

To stop a hung run, prefer **Ctrl+C** or, on Linux and macOS, send **SIGTERM** to
Allure so it can stop the supervised processes. Forcefully killing Allure on
Linux or macOS may leave those processes running. On Windows, killing Allure is
safe for process cleanup: Windows automatically terminates the job and its
remaining processes. A forced exit can still prevent report finalization.

## Official CI/CD Integrations

- [GitHub Actions](https://github.com/marketplace/actions/allure-report-official)
- [Azure DevOps](https://marketplace.visualstudio.com/items?itemName=qameta.allure-azure-pipelines)
