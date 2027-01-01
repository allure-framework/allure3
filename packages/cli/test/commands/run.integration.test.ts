import { type ExecFileException, type ExecFileOptionsWithStringEncoding, execFile, spawn } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { formatProcessLogAttachmentName } from "@allurereport/plugin-agent";
import type { PluginSummary } from "@allurereport/plugin-api";
import AdmZip from "adm-zip";
import { attachment, epic, feature, label, step, story } from "allure-js-commons";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import { stopProcessTree, terminationOf } from "../../src/utils/process.js";

const execFileAsync = promisify(execFile);
const commandsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(commandsDir, "../../../..");
const yarnRcPath = join(repoRoot, ".yarnrc.yml");
const requiredPackageEntryPoints = {
  "@allurereport/plugin-log": join(repoRoot, "packages", "plugin-log", "dist", "index.js"),
  "allure": join(repoRoot, "packages", "cli", "dist", "cli.js"),
};
const cliPath = join(repoRoot, "packages", "cli", "cli.js");
const simpleResultFixture = join(repoRoot, "packages", "reader", "test", "resources", "allure2data", "simple.json");
const maxBuffer = 10 * 1024 * 1024;

type RunCommandOptions = ExecFileOptionsWithStringEncoding;

const childEnvironment = (overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("ALLURE_"))),
  ...overrides,
});

const runCommand = async (command: string, args: string[], options: RunCommandOptions = {}) => {
  const { env: customEnv, ...restOptions } = options;

  return await execFileAsync(command, args, {
    cwd: repoRoot,
    env: childEnvironment(customEnv),
    maxBuffer,
    ...restOptions,
    encoding: "utf8",
  });
};

const runCommandWithExitCode = async (command: string, args: string[], options: RunCommandOptions = {}) => {
  try {
    const result = await runCommand(command, args, options);

    return {
      ...result,
      exitCode: 0,
    };
  } catch (error) {
    const { code, killed, signal, stdout, stderr } = error as ExecFileException;
    if (killed || signal || typeof code !== "number") {
      throw error;
    }

    return { stdout: stdout?.toString() ?? "", stderr: stderr?.toString() ?? "", exitCode: code };
  }
};

const pathExists = async (filePath: string) => {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
};

const readOverview = async (output: string): Promise<PluginSummary[]> => {
  const html = await readFile(join(output, "index.html"), "utf8");
  const summaries = html.match(/window\.reportSummaries\s*=\s*(\[.*\])/);

  if (!summaries) {
    throw new Error("Missing report summaries in the overview");
  }

  return JSON.parse(summaries[1]);
};

const attachCommandOutput = async (name: string, output: { stdout: string; stderr: string }) => {
  await attachment(`${name} stdout`, output.stdout || "<empty>", "text/plain");

  if (output.stderr) {
    await attachment(`${name} stderr`, output.stderr, "text/plain");
  }
};

const writeJson = async (filePath: string, value: unknown) => {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
};

const writeJsonl = async (filePath: string, lines: unknown[]) => {
  await writeFile(filePath, lines.map((line) => JSON.stringify(line)).join("\n"), "utf-8");
};

const stripAnsi = (value: string) => value.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");

const resolveYarnInvocation = async () => {
  const yarnRc = await readFile(yarnRcPath, "utf-8");
  const configuredYarnPath = /^yarnPath:\s+(.+)$/m.exec(yarnRc)?.[1]?.trim();

  if (configuredYarnPath) {
    const resolvedYarnPath = resolve(repoRoot, configuredYarnPath);

    if (await pathExists(resolvedYarnPath)) {
      return {
        command: process.execPath,
        args: [resolvedYarnPath],
      };
    }
  }

  if (process.env.npm_execpath) {
    if (/\.(?:c|m)?js$/u.test(process.env.npm_execpath)) {
      return {
        command: process.execPath,
        args: [process.env.npm_execpath],
      };
    }

    if (process.platform === "win32" && !/\.[^./\\]+$/u.test(process.env.npm_execpath)) {
      const windowsShimPath = `${process.env.npm_execpath}.cmd`;

      if (await pathExists(windowsShimPath)) {
        return {
          command: windowsShimPath,
          args: [],
        };
      }
    }

    return {
      command: process.env.npm_execpath,
      args: [],
    };
  }

  return {
    command: process.platform === "win32" ? "yarn.cmd" : "yarn",
    args: [],
  };
};

const runYarnCommand = async (args: string[], options: RunCommandOptions = {}) => {
  const yarnInvocation = await resolveYarnInvocation();

  return await runCommand(yarnInvocation.command, [...yarnInvocation.args, ...args], options);
};

// Child processes load compiled workspace packages, so build outputs must be be up to date before tests start.
// We can't easily check if the build outputs are up to date, so we just verify their existence.
beforeAll(async () => {
  const packagesMissingBuildOutputs: string[] = [];

  for (const [name, path] of Object.entries(requiredPackageEntryPoints)) {
    if (!(await pathExists(path))) {
      packagesMissingBuildOutputs.push(name);
    }
  }

  if (packagesMissingBuildOutputs.length > 0) {
    throw new Error(
      `These integration tests launch the compiled CLI in child processes, which load workspace packages from dist. ` +
        `Required build outputs are missing for: ${packagesMissingBuildOutputs.join(", ")}. ` +
        "Run `yarn build` from the repository root before running these tests.",
    );
  }
});

describe("run command integration", () => {
  let tempDir: string;

  beforeEach(async () => {
    await epic("coverage");
    await feature("cli-run");
    await story("run.integration");
    await label("coverage", "cli-run");
  });

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "allure-cli-agent-"));
  });

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it.each(["run", "watch"])(
    "refuses to clear the working directory before %s starts",
    async (command) => {
      const cwd = await mkdtemp(join(tempDir, "unsafe-output-"));
      const marker = join(cwd, "keep.txt");
      await writeFile(marker, "keep");
      const args = command === "run" ? ["--", process.execPath, "-e", "require('fs').writeFileSync('ran', 'yes')"] : [];
      const result = await runCommandWithExitCode(process.execPath, [cliPath, command, "--output", ".", ...args], {
        cwd,
        timeout: 15000,
      });

      await attachCommandOutput(command, result);
      expect(result.exitCode).toBe(1);
      expect(result.stdout + result.stderr).toContain("working directory");
      expect(await readFile(marker, "utf8")).toBe("keep");
      expect(await pathExists(join(cwd, "ran"))).toBe(false);
      expect(result.stdout).not.toContain("Press Ctrl+C to exit");
    },
    20000,
  );

  it.each(["snapshot", "report/snapshot"])(
    "keeps the previous report when run writes a dump to %s",
    async (dump) => {
      const cwd = await mkdtemp(join(tempDir, "dump-output-"));
      const output = join(cwd, "report");
      const index = join(output, "index.html");

      await mkdir(output);
      await writeFile(index, "previous report");
      const result = await runCommandWithExitCode(
        process.execPath,
        [cliPath, "run", "--output", output, "--dump", dump, "--", process.execPath, "-e", "process.exit(0)"],
        { cwd, timeout: 15_000 },
      );

      await attachCommandOutput("run --dump", result);
      expect(result.exitCode).toBe(0);
      expect(await readFile(index, "utf8")).toBe("previous report");
      expect(new AdmZip(join(cwd, `${dump}.zip`)).getEntry("test-results.json")).not.toBeNull();
    },
    20_000,
  );

  it("keeps the previous report when generate --clean writes a dump and replaces it when restoring the dump", async () => {
    const cwd = await mkdtemp(join(tempDir, "generate-dump-"));
    const config = join(cwd, "allurerc.json");
    const output = join(cwd, "report");
    const index = join(output, "index.html");
    const marker = join(output, "old.txt");
    const results = join(cwd, "results");
    const generate = [cliPath, "generate", "--output", output, "--clean"];

    await mkdir(results);
    await writeFile(join(results, "simple-result.json"), await readFile(simpleResultFixture));
    await mkdir(output);
    await writeFile(index, "previous report");
    await writeFile(marker, "old asset");
    await writeJson(config, { dump: "snapshot" });

    const saved = await runCommand(process.execPath, [...generate, results], { cwd, timeout: 15_000 });
    expect(await readFile(index, "utf8")).toBe("previous report");
    expect(await readFile(marker, "utf8")).toBe("old asset");
    expect(saved.stderr).toContain("Ignoring --clean");

    await writeJson(config, {});
    await runCommand(process.execPath, [...generate, "--dump", "snapshot.zip"], { cwd, timeout: 15_000 });
    await expect(stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(index)).size).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(join(output, "summary.json"), "utf8")).stats.passed).toBe(1);
  }, 35_000);

  it("persists a global error when SIGINT interrupts allure run", async () => {
    const fixtureDir = join(tempDir, "sigint-global-error");
    const outputDir = join(fixtureDir, "report");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const runnerPath = join(fixtureDir, "runner.mjs");
    const preloadPath = join(fixtureDir, "interrupt.mjs");
    const readyMarker = "sigint-global-error-target-ready";
    const cleanupMarker = "sigint-global-error-target-cleaned-up";

    await step("prepare a cooperative child and interrupt the CLI only after child readiness", async () => {
      await mkdir(fixtureDir, { recursive: true });
      await writeFile(
        configPath,
        `export default {
          output: ${JSON.stringify(outputDir)},
          plugins: { awesome: { options: { singleFile: false } } }
        };`,
        "utf-8",
      );
      await writeFile(
        runnerPath,
        `
          const timeout = setTimeout(() => process.exit(42), 20000);
          process.once("SIGINT", () => {
            clearTimeout(timeout);
            console.log(${JSON.stringify(cleanupMarker)});
            process.exitCode = 20;
          });
          console.log(${JSON.stringify(readyMarker)});
        `,
        "utf-8",
      );
      // Windows cannot deliver SIGINT using child.kill(). Emit it inside the CLI
      // after its real supervisor forwards the ready marker from the child.
      await writeFile(
        preloadPath,
        `
          const write = process.stdout.write.bind(process.stdout);
          let output = "";
          let interrupted = false;
          process.stdout.write = (chunk, ...args) => {
            const result = write(chunk, ...args);
            output += chunk.toString();
            if (!interrupted && output.includes(${JSON.stringify(readyMarker)})) {
              interrupted = true;
              setImmediate(() => process.emit("SIGINT", "SIGINT"));
            }
            return result;
          };
        `,
        "utf-8",
      );
    });

    await step("run the built CLI and verify the child handles SIGINT", async () => {
      const result = await runCommandWithExitCode(
        process.execPath,
        [
          "--import",
          pathToFileURL(preloadPath).href,
          cliPath,
          "run",
          "--cwd",
          fixtureDir,
          "--config",
          configPath,
          "--",
          process.execPath,
          runnerPath,
        ],
        { timeout: 40_000 },
      );
      await attachCommandOutput("SIGINT-interrupted allure run", result);
      expect(result.stdout).toContain(readyMarker);
      expect(result.stdout).toContain(cleanupMarker);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(20);
    });

    await step("verify a global error was added", async () => {
      const globalsContent = await readFile(join(outputDir, "widgets", "globals.json"), "utf-8");
      await attachment("interrupted run report globals", globalsContent, "application/json");
      const globals = JSON.parse(globalsContent);
      expect(globals.errors).toEqual([
        expect.objectContaining({ message: "The test run was interrupted. Some tests may not have run." }),
      ]);
      await expect(stat(join(outputDir, "index.html"))).resolves.toBeTruthy();
    });
  }, 60_000);

  it("prints the agent task map from built CLI help", async () => {
    let stdout = "";
    let stderr = "";

    await step("run built agent help", async () => {
      const helpResult = await runCommand(process.execPath, [cliPath, "agent", "--help"]);

      stdout = helpResult.stdout;
      stderr = helpResult.stderr;
      await attachCommandOutput("agent help", helpResult);
    });

    await step("verify agent task map help", async () => {
      expect(stderr).toBe("");
      expect(stdout).toContain("Multiple commands match your selection:");
      expect(stdout).toContain("Agent task map:");
      expect(stdout).toContain("allure --version");
      expect(stdout).toContain("allure agent --help");
      expect(stdout).toContain("allure agent capabilities");
      expect(stdout).toContain("allure agent --goal ... -- <command>");
      expect(stdout).toContain("allure agent inspect --dump <archive-or-glob>");
      expect(stdout).toContain("allure agent latest");
      expect(stdout).toContain("allure agent state-dir");
      expect(stdout).toContain("allure agent select --latest");
      expect(stdout).toContain("allure agent select --from <output-dir>");
      expect(stdout).toContain("allure agent --rerun-latest -- <command>");
      expect(stdout).toContain("allure agent --rerun-from <output-dir> -- <command>");
      expect(stdout).toContain("ALLURE_AGENT_STATE_DIR=<dir>");
    });
  }, 240_000);

  it("prints structured agent capabilities from the built CLI", async () => {
    let stdout = "";
    let stderr = "";

    await step("run built agent capabilities command", async () => {
      const result = await runYarnCommand(["allure", "agent", "capabilities", "--json"]);

      stdout = result.stdout;
      stderr = result.stderr;
      await attachCommandOutput("agent capabilities", result);
    });

    await step("verify built agent capabilities output", async () => {
      const capabilities = JSON.parse(stdout) as {
        schema: string;
        commands: {
          run: {
            supported: boolean;
            options: string[];
          };
          inspect: {
            supported: boolean;
            options: string[];
          };
          latest: {
            output: string[];
          };
          select: {
            supported: boolean;
            presets: string[];
            output: string[];
          };
          query: {
            supported: boolean;
          };
        };
        expectations: {
          inline: {
            expected: {
              fullNames: boolean;
            };
            forbidden: {
              labels: boolean;
              fullNames: boolean;
            };
            evidence: {
              attachmentFilters: string[];
            };
          };
        };
        output: {
          files: string[];
        };
        humanReports: {
          defaultMode: string;
          statusManifest: string;
          defaultGeneratedPath: string;
          discovery: string[];
        };
        unsupported: {
          discovery: boolean;
          localAgentService: boolean;
        };
      };

      expect(stderr).toBe("");
      expect(capabilities.schema).toBe("allure-agent-capabilities/v1");
      expect(capabilities.commands.run.supported).toBe(true);
      expect(capabilities.commands.inspect.supported).toBe(true);
      expect(capabilities.commands.inspect.options).toContain("--dump");
      expect(capabilities.commands.inspect.options).toContain("--config");
      expect(capabilities.commands.inspect.options).toContain("--output");
      expect(capabilities.commands.inspect.options).toContain("--report");
      expect(capabilities.commands.inspect.options).toContain("--report-name");
      expect(capabilities.commands.inspect.options).toContain("--history-limit");
      expect(capabilities.commands.inspect.options).toContain("--hide-labels");
      expect(capabilities.commands.run.options).toContain("--report");
      expect(capabilities.commands.run.options).toContain("--expect-test");
      expect(capabilities.commands.latest.output).toEqual(["agent output: <dir>", "agent index: <dir>/index.md"]);
      expect(capabilities.commands.select.supported).toBe(true);
      expect(capabilities.commands.select.output).toEqual([
        "stdout-testplan-json",
        "file-testplan-json",
        "file-summary",
      ]);
      expect(capabilities.commands.select.presets).toEqual(["review", "failed", "unsuccessful", "all"]);
      expect(capabilities.commands.query.supported).toBe(true);
      expect(capabilities.expectations.inline.expected.fullNames).toBe(true);
      expect(capabilities.expectations.inline.forbidden.labels).toBe(true);
      expect(capabilities.expectations.inline.forbidden.fullNames).toBe(false);
      expect(capabilities.expectations.inline.evidence.attachmentFilters).toEqual(["name", "content-type"]);
      expect(capabilities.output.files).toContain("manifest/run.json");
      expect(capabilities.output.files).toContain("manifest/human-report.json");
      expect(capabilities.output.files).toContain("awesome/index.html");
      expect(capabilities.humanReports.defaultMode).toBe("auto");
      expect(capabilities.humanReports.statusManifest).toBe("manifest/human-report.json");
      expect(capabilities.humanReports.defaultGeneratedPath).toBe("awesome/index.html");
      expect(capabilities.humanReports.discovery).toEqual(
        expect.arrayContaining([
          expect.stringContaining("allure agent latest"),
          expect.stringContaining("If the status is `generated`"),
        ]),
      );
      expect(capabilities.unsupported.discovery).toBe(true);
      expect(capabilities.unsupported).not.toHaveProperty("query");
      expect(capabilities.unsupported.localAgentService).toBe(true);
    });
  }, 240_000);

  it.each([
    { hook: "prepare", mode: "report", minTestsCount: 1, status: "passed", exitCode: 0 },
    { hook: "done", mode: "report", minTestsCount: 2, status: "failed", exitCode: 1 },
    { hook: "exit", mode: "dump", minTestsCount: 2, status: "failed", exitCode: 1 },
  ])(
    "finishes generate when a plugin buffers quality gate results until $hook ($mode)",
    async ({ hook, mode, minTestsCount, status, exitCode }) => {
      const cwd = join(tempDir, `generate-ack-${hook}-${mode}`);
      const results = join(cwd, "allure-results");
      const output = join(cwd, "report");
      const config = join(cwd, "allurerc.json");
      const plugin = join(cwd, "buffer.mjs");
      const delivered = join(cwd, "delivered.json");
      const scratch = join(cwd, "tmp");
      const input = join(cwd, "input");
      const dump = mode === "dump" ? join(cwd, "merged") : undefined;
      const generate = [cliPath, "generate", "--no-update-notifier", "--config", config];

      await mkdir(results, { recursive: true });
      await mkdir(scratch);
      await writeFile(join(results, "one-attachment.txt"), "evidence");
      await writeJson(join(results, "one-result.json"), {
        uuid: "one",
        name: "one",
        status: "passed",
        attachments: [{ name: "evidence", source: "one-attachment.txt", type: "text/plain" }],
      });
      if (dump) {
        await writeJson(config, { dump: input, plugins: {} });
        await runCommand(process.execPath, [...generate, results], { cwd, timeout: 15_000 });
      }
      await writeJson(config, {
        output,
        dump,
        qualityGate: { enabled: true, rules: [{ minTestsCount }] },
        plugins: { buffer: { import: plugin } },
      });
      await writeFile(
        plugin,
        `
import { readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
export default class BufferedPlugin {
  static supportsDump = true;
  async start(context, store, realtime) {
    const ack = Promise.withResolvers();
    const hook = ${JSON.stringify(hook)};
    let status;
    const deliver = () => {
      writeFileSync(${JSON.stringify(delivered)}, JSON.stringify({ status, dirs: readdirSync(tmpdir()) }));
      ack.resolve();
    };
    if (hook === "exit") process.once("exit", deliver);
    else this[hook] = deliver;
    realtime.onQualityGateResults(([result]) => {
      status = result.status;
      return ack.promise;
    });
  }
}`,
      );

      const result = await runCommandWithExitCode(
        process.execPath,
        [...generate, ...(dump ? ["--dump", `${input}.zip`] : [results])],
        { cwd, timeout: 15_000, env: { TMPDIR: scratch, TMP: scratch, TEMP: scratch } },
      );

      await attachCommandOutput("generate with a buffered plugin", result);
      await step("verify the exit code, plugin acknowledgement and generated files", async () => {
        expect(result.exitCode).toBe(exitCode);
        const acknowledgement = JSON.parse(await readFile(delivered, "utf8"));
        expect(acknowledgement.status).toBe(status);
        if (dump) {
          // The input must survive until the listener runs at exit, then be removed.
          const dirs = acknowledgement.dirs.filter((name: string) => name.startsWith("input"));
          expect(dirs).toHaveLength(1);
          expect(await readdir(scratch)).not.toContain(dirs[0]);
          const archive = new AdmZip(`${dump}.zip`);
          const [id] = Object.keys(JSON.parse(archive.readAsText("attachments.json")));
          expect(archive.readAsText(id)).toBe("evidence");
          return;
        }
        const qualityGate = JSON.parse(await readFile(join(output, "quality-gate.json"), "utf8"));
        expect(qualityGate).toEqual([expect.objectContaining({ status })]);
        const registry = JSON.parse(await readFile(join(output, "test-results.json"), "utf8"));
        expect(Object.values(registry.byId)).toEqual([expect.objectContaining({ name: "one", status: "passed" })]);
      });
    },
    35_000,
  );

  it("rejects duplicate normalized plugin IDs before cleaning the previous report", async () => {
    const cwd = await mkdtemp(join(tempDir, "duplicate-plugins-"));
    const results = join(cwd, "results");
    const output = join(cwd, "report");
    await mkdir(results);
    await writeFile(join(results, "simple-result.json"), await readFile(simpleResultFixture));
    await mkdir(output);
    await writeFile(join(output, "index.html"), "previous report");
    await writeJson(join(cwd, "allurerc.json"), {
      plugins: { "awesome": {}, "@company/awesome": { import: "classic" } },
    });

    const result = await runCommandWithExitCode(
      process.execPath,
      [cliPath, "generate", results, "--output", output, "--clean"],
      { cwd, timeout: 15_000 },
    );
    await attachCommandOutput("duplicate plugin IDs", result);
    expect(result.exitCode).toBe(1);
    expect(result.stderr + result.stdout).toContain('Duplicate plugin ID "awesome"');
    expect(await readFile(join(output, "index.html"), "utf8")).toBe("previous report");
  }, 20_000);

  it.each([
    { plugin: "awesome", code: 0, fatal: false },
    { plugin: "classic", code: 0, fatal: false },
    { plugin: "classic", code: 7, fatal: false },
    { plugin: "classic", code: 7, fatal: true },
  ])(
    "fails run when $plugin cannot write a report (worker exit $code, fatal prepare $fatal)",
    async ({ plugin, code, fatal }) => {
      const cwd = await mkdtemp(join(tempDir, "run-output-conflict-"));
      const config = join(cwd, "config.json");
      const runner = join(cwd, "runner.cjs");
      const extra = join(cwd, "extra.mjs");
      if (fatal) {
        await writeFile(
          extra,
          `
          import { PluginFatalError } from ${JSON.stringify(import.meta.resolve("@allurereport/plugin-api"))};
          export default class {
            prepare() { throw new PluginFatalError("metrics push failed"); }
          }
        `,
        );
      }
      await writeJson(config, {
        output: join(cwd, "out"),
        plugins: { [plugin]: {}, ...(fatal && { extra: { import: extra } }) },
      });
      await writeFile(
        runner,
        `
      const fs = require("node:fs");
      fs.mkdirSync("allure-results", { recursive: true });
      fs.copyFileSync(process.argv[2], "allure-results/simple-result.json");
      fs.mkdirSync("out/${plugin}/data", { recursive: true });
      fs.writeFileSync("out/${plugin}/data/test-results", "conflict");
      process.exitCode = ${code};
    `,
      );
      const result = await runCommandWithExitCode(
        process.execPath,
        [cliPath, "run", "--config", config, "--", process.execPath, runner, simpleResultFixture],
        { cwd, timeout: 20_000 },
      );
      await attachCommandOutput("run with a report write error", result);
      expect(result.stderr).toMatch(/EEXIST.*test-results/);
      if (fatal) {
        expect(result.stderr).toContain("metrics push failed");
      }
      expect(result.exitCode).toBe(code === 0 ? 1 : code);
      expect(await pathExists(join(cwd, "out/index.html"))).toBe(false);
    },
    25_000,
  );

  it.each([
    { command: "awesome", plugin: "awesome", other: "off", conflict: "cards" },
    { command: "classic", plugin: "classic", other: "off", conflict: "cards" },
    { command: "allure2", plugin: "allure2", other: "off", conflict: "site" },
    { command: "dashboard", plugin: "dashboard", other: "off", conflict: "site" },
    { command: "generate", plugin: "classic", other: "off", conflict: "cards" },
    { command: "generate", plugin: "awesome", other: "off", conflict: "cards" },
    { command: "generate", plugin: "classic", other: "before", conflict: "cards" },
    { command: "generate", plugin: "awesome", other: "after", conflict: "cards" },
    { command: "generate", plugin: "awesome", other: "after", conflict: "stale" },
    { command: "generate", plugin: "awesome", other: "after", conflict: "site" },
  ])(
    "$command fails when $plugin cannot write its report (other report $other, conflict $conflict)",
    async ({ command, plugin, other, conflict }) => {
      const healthy = plugin === "classic" ? "awesome" : "classic";
      const cwd = await mkdtemp(join(tempDir, "output-conflict-"));
      const results = join(cwd, "results");
      const config = join(cwd, "config.json");
      await mkdir(results, { recursive: true });
      await writeFile(join(results, "simple-result.json"), await readFile(simpleResultFixture));
      if (command === "generate") {
        await writeJson(config, {
          plugins: {
            ...(other === "before" && { [healthy]: {} }),
            site: { import: plugin },
            ...(other === "after" && { [healthy]: {} }),
          },
        });
      } else {
        await writeJson(config, {});
      }

      for (const blocked of [false, true]) {
        await step(blocked ? `generate with a ${conflict} conflict` : "generate a working report", async () => {
          const output = join(cwd, blocked ? "blocked" : "control");
          if (blocked) {
            const dir = join(output, command === "generate" ? "site" : command);
            const file = conflict === "site" ? dir : join(dir, "data", "test-results");
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, "conflict");
            if (conflict === "stale") {
              await writeFile(join(dir, "index.html"), "previous report");
            }
          }

          const result = await runCommandWithExitCode(
            process.execPath,
            [cliPath, command, results, "--config", config, "--output", output],
            { cwd, timeout: 15_000 },
          );
          await attachCommandOutput(command, result);
          expect(result.exitCode).toBe(blocked ? 1 : 0);
          const site = other === "off" ? output : join(output, "site");
          if (blocked && conflict === "stale") {
            expect(await readFile(join(site, "index.html"), "utf8")).toBe("previous report");
          } else {
            expect(await pathExists(join(site, "index.html"))).toBe(!blocked);
          }
          if (other !== "off") {
            const html = await readFile(join(output, healthy, "index.html"), "utf8");
            expect(html).toContain('"overviewHref":"../index.html"');
            const summaries = await readOverview(output);
            expect(summaries.find(({ pluginId }) => pluginId === healthy)?.href).toBe(`${healthy}/`);
            const failedReport = summaries.find(({ pluginId }) => pluginId === "site");
            expect(failedReport?.stats.total).toBe(1);
            expect(failedReport?.remoteHref ?? failedReport?.href).toBe(blocked ? undefined : "site/");
          }
          if (blocked) {
            expect(result.stderr).toMatch(conflict === "site" ? /ENOTDIR|EEXIST/ : /EEXIST.*test-results/);
            expect(result.stdout).not.toContain("successfully generated");
          } else if (command !== "generate") {
            expect(result.stdout).toContain("successfully generated");
          }
        });
      }
    },
    35_000,
  );

  it("imports the config API without running the caller's command line", async () => {
    const consumer = `
      import { defineConfig } from "allure";
      console.log(defineConfig({ name: "consumer" }).name);
    `;

    const result = await runCommand(process.execPath, [
      "--input-type=module",
      "--eval",
      consumer,
      "--",
      "consumer",
      "--version",
    ]);

    expect(result.stdout.trim()).toBe("consumer");
    expect(result.stderr).toBe("");
  });

  it("generates a single report when the config imports a separate installation of allure", async () => {
    const cwd = join(tempDir, "project-with-allure");
    const local = join(cwd, "node_modules", "allure");
    const results = join(cwd, "allure-results");

    await cp(join(dirname(cliPath), "dist"), join(local, "dist"), { recursive: true });
    await copyFile(join(dirname(cliPath), "package.json"), join(local, "package.json"));
    await symlink(join(repoRoot, "node_modules"), join(local, "node_modules"), "junction");
    await mkdir(results);
    await copyFile(simpleResultFixture, join(results, "simple-result.json"));
    await writeFile(
      join(cwd, "allurerc.mjs"),
      `import { defineConfig } from "allure";
      export default defineConfig({ historyPath: "./history.jsonl" });`,
    );

    const result = await runCommandWithExitCode(process.execPath, [cliPath, "generate", "allure-results"], {
      cwd,
      env: { HOME: cwd, USERPROFILE: cwd },
      timeout: 15_000,
    });

    await attachCommandOutput("generate with a separate installation", result);
    expect(result.exitCode).toBe(0);
    expect(await pathExists(join(cwd, "allure-report", "index.html"))).toBe(true);
    const history = await readFile(join(cwd, "history.jsonl"), "utf8");
    const entries = history.trim().split("\n");
    expect(entries).toHaveLength(1);
    expect(Object.values(JSON.parse(entries[0]).testResults)).toMatchObject([{ status: "passed" }]);
  }, 20_000);

  it("runs the built generate command with a TypeScript config", async () => {
    const fixtureDir = join(tempDir, "typescript-config-generate");
    const resultsDir = join(fixtureDir, "allure-results");
    const outputDir = join(fixtureDir, "typed-report");
    const configPath = join(fixtureDir, "allurerc.ts");
    const resultPath = join(resultsDir, "simple-result.json");
    const configSource = `
import type { AllureConfig } from "allure";

const config = {
  name: "Typed CLI Report",
  output: ${JSON.stringify(outputDir)},
} satisfies AllureConfig;

export default config;
`.trimStart();

    let stderr = "";

    await step("prepare TypeScript config fixture", async () => {
      await mkdir(resultsDir, { recursive: true });
      await writeFile(configPath, configSource, "utf-8");
      await writeFile(resultPath, await readFile(simpleResultFixture, "utf-8"), "utf-8");
      await attachment("typescript config", configSource, "text/plain");
    });

    await step("run built generate command with TypeScript config", async () => {
      const result = await runCommand(process.execPath, [
        cliPath,
        "generate",
        "--cwd",
        fixtureDir,
        "--config",
        configPath,
        resultsDir,
      ]);

      stderr = result.stderr;
      await attachCommandOutput("generate with TypeScript config", result);
    });

    await step("verify generated report uses TypeScript config", async () => {
      await expect(stat(join(outputDir, "index.html"))).resolves.toBeTruthy();
      expect(stderr).toBe("");
    });
  }, 240_000);

  it("reports the output of awesome when dump is configured", async () => {
    const cwd = join(tempDir, "awesome-dump");
    const config = join(cwd, "allurerc.json");
    const results = join(cwd, "allure-results");
    const args = [cliPath, "awesome", results, "-o", "report"];

    await mkdir(results, { recursive: true });
    await writeFile(join(results, "one-result.json"), await readFile(simpleResultFixture));

    await step("generate the report without a dump", async () => {
      await writeJson(config, {});
      const result = await runCommand(process.execPath, args, { cwd });
      await attachCommandOutput("report", result);
      expect(await pathExists(join(cwd, "report", "index.html"))).toBe(true);
      expect(result.stdout).toContain("the report successfully generated");
      expect(result.stdout + result.stderr).not.toContain("Created a ZIP dump");
    });

    await step("write a dump while the previous report is still present", async () => {
      await writeJson(config, { dump: "archive" });
      const result = await runCommand(process.execPath, args, { cwd });
      await attachCommandOutput("dump", result);
      const archive = new AdmZip(join(cwd, "archive.zip"));
      expect(archive.readAsText("test-results.json")).toContain("Passed test");
      expect(result.stdout).toContain("Created a ZIP dump");
      expect(result.stdout + result.stderr).not.toContain("report successfully generated");
    });

    await step("fail to write the dump when its parent is a file", async () => {
      await writeJson(config, { dump: "archive.zip/blocked" });
      const result = await runCommandWithExitCode(process.execPath, args, { cwd });
      await attachCommandOutput("failed dump", result);
      const output = result.stdout + result.stderr;
      expect(result.exitCode).toBe(1);
      expect(output).toMatch(/ENOTDIR|EEXIST|ENOENT/);
      expect(output).toMatch(/archive\.zip[\\/]blocked/);
      expect(output).not.toContain("Created a ZIP dump");
      expect(output).not.toContain("report successfully generated");
    });
  }, 35_000);

  it.each([false, true])(
    "stores per-environment quality gates in dumps without revalidating the combined report (distinct exit: %s)",
    async (distinctExit) => {
      const fixtureDir = join(tempDir, `generate-quality-gate-dumps-${distinctExit}`);
      const linuxResultsDir = join(fixtureDir, "linux-results");
      const windowsResultsDir = join(fixtureDir, "windows-results");
      const linuxConfigPath = join(fixtureDir, "linux.mjs");
      const windowsConfigPath = join(fixtureDir, "windows.mjs");
      const flags = distinctExit ? ["--distinct-quality-gate-exit-code"] : [];
      const finalConfigPath = join(fixtureDir, "final.mjs");
      const linuxDump = join(fixtureDir, "linux-dump");
      const windowsDump = join(fixtureDir, "windows-dump");
      const outputDir = join(fixtureDir, "report");
      const environmentsSource = `
  environments: {
    linux: { name: "Linux", matcher: () => false },
    windows: { name: "Windows", matcher: () => false }
  }`;
      const environmentConfig = (environment: string, dump: string) =>
        `
export default {
  name: "${environment} results",
  environment: ${JSON.stringify(environment)},
  dump: ${JSON.stringify(dump)},
  qualityGate: {
    rules: [{ maxFailures: 0 }]
  },
${environmentsSource}
};
`.trimStart();
      const finalConfig = `
export default {
  name: "Combined report",
  output: ${JSON.stringify(outputDir)},
${environmentsSource}
};
`.trimStart();
      const linuxResult = {
        uuid: "linux-passed",
        historyId: "linux-passed-history",
        name: "Linux passed test",
        fullName: "Quality Gate Suite > Linux passed test",
        status: "passed",
        start: 1,
        stop: 2,
      };
      const windowsResult = {
        uuid: "windows-failed",
        historyId: "windows-failed-history",
        name: "Windows failed test",
        fullName: "Quality Gate Suite > Windows failed test",
        status: "failed",
        start: 1,
        stop: 2,
      };

      await step("prepare per-environment result and config fixtures", async () => {
        await mkdir(linuxResultsDir, { recursive: true });
        await mkdir(windowsResultsDir, { recursive: true });
        await writeJson(join(linuxResultsDir, "linux-result.json"), linuxResult);
        await writeJson(join(windowsResultsDir, "windows-result.json"), windowsResult);
        await writeFile(linuxConfigPath, environmentConfig("linux", linuxDump), "utf-8");
        await writeFile(windowsConfigPath, environmentConfig("windows", windowsDump), "utf-8");
        await writeFile(finalConfigPath, finalConfig, "utf-8");
      });

      await step("generate passing and failing environment dumps", async () => {
        const linux = await runCommandWithExitCode(process.execPath, [
          cliPath,
          "generate",
          "--cwd",
          fixtureDir,
          "--config",
          linuxConfigPath,
          ...flags,
          linuxResultsDir,
        ]);
        const windows = await runCommandWithExitCode(process.execPath, [
          cliPath,
          "generate",
          "--cwd",
          fixtureDir,
          "--config",
          windowsConfigPath,
          ...flags,
          windowsResultsDir,
        ]);

        await attachCommandOutput("linux dump generation", linux);
        await attachCommandOutput("windows dump generation", windows);

        expect(linux.exitCode).toBe(0);
        expect(windows.exitCode).toBe(distinctExit ? 2 : 1);
        expect(stripAnsi(windows.stderr)).toContain("Quality Gate failed");
        await expect(stat(`${linuxDump}.zip`)).resolves.toBeTruthy();
        await expect(stat(`${windowsDump}.zip`)).resolves.toBeTruthy();
      });

      await step("combine dumps without an aggregate quality gate", async () => {
        const combined = await runCommandWithExitCode(process.execPath, [
          cliPath,
          "generate",
          "--cwd",
          fixtureDir,
          "--config",
          finalConfigPath,
          ...flags,
          "--dump",
          `${linuxDump}.zip`,
          "--dump",
          `${windowsDump}.zip`,
        ]);

        await attachCommandOutput("combined report generation", combined);
        expect(combined.exitCode).toBe(0);
      });

      await step("verify restored quality gates keep environment attribution", async () => {
        const qualityGateWidget = JSON.parse(
          await readFile(join(outputDir, "widgets", "quality-gate.json"), "utf-8"),
        ) as Record<string, { status: "passed" | "failed"; environment?: string }[]>;

        expect(Object.keys(qualityGateWidget).sort()).toEqual(["linux", "windows"]);
        expect(qualityGateWidget.linux).toEqual([
          expect.objectContaining({
            status: "passed",
            environment: "Linux",
          }),
        ]);
        expect(qualityGateWidget.windows).toEqual([
          expect.objectContaining({
            status: "failed",
            environment: "Windows",
          }),
        ]);
        expect(Object.values(qualityGateWidget).flat()).toHaveLength(2);
      });
    },
    240_000,
  );

  it("keeps incomplete inputs from outside a focused rerun", async () => {
    const dir = join(tempDir, "allure-results");
    await mkdir(dir);
    await writeJson(join(tempDir, "allurerc.json"), { qualityGate: { rules: [{ maxFailures: 0 }] } });
    await writeFile(
      join(tempDir, "runner.cjs"),
      `
const fs = require("node:fs");
const retry = !!process.env.ALLURE_TESTPLAN_PATH;
if (!retry) fs.writeFileSync("allure-results/lost-result.json", "{");
const id = retry ? "second" : "first";
fs.writeFileSync("allure-results/" + id + "-result.json", JSON.stringify({
  uuid: id, historyId: "retry", name: "retry", fullName: "retry", status: retry ? "passed" : "failed",
  start: retry ? 3 : 1, stop: retry ? 4 : 2
}));
`,
    );
    const result = await runCommandWithExitCode(
      process.execPath,
      [cliPath, "run", "--rerun", "1", "--", process.execPath, "runner.cjs"],
      { cwd: tempDir },
    );
    expect(result.exitCode).toBe(1);
    const gate = JSON.parse(await readFile(join(tempDir, "allure-report", "quality-gate.json"), "utf8"));
    expect(gate).toMatchObject([
      { key: "maxFailures", status: "passed" },
      { key: "incompleteResults", status: "failed", details: { message: expect.stringContaining("lost-result.json") } },
    ]);
  }, 60000);

  it("restarts the full command after a fast-failing Quality Gate", async () => {
    const fixtureDir = join(tempDir, "quality-gate-rerun");
    const resultsDir = join(fixtureDir, "allure-results");
    const outputDir = join(fixtureDir, "allure-report");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const runnerPath = join(fixtureDir, "runner.mjs");
    const invocationsPath = join(fixtureDir, "invocations.jsonl");
    const configSource = `
export default {
  output: ${JSON.stringify(outputDir)},
  qualityGate: {
    rules: [{ maxFailures: 0, fastFail: true }]
  }
};
`.trimStart();
    const runnerSource = `
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const resultsDir = ${JSON.stringify(resultsDir)};
const invocationsPath = ${JSON.stringify(invocationsPath)};
const testPlanPath = process.env.ALLURE_TESTPLAN_PATH;
const testPlan = testPlanPath ? JSON.parse(await readFile(testPlanPath, "utf-8")) : undefined;
const rerun = process.env.ALLURE_RERUN;
const isRerun = rerun !== undefined;

if (!isRerun) {
  await writeFile(join(resultsDir, "partial-result.json"), "{");
}
await appendFile(invocationsPath, JSON.stringify({ rerun, testPlanPath, testPlan }) + "\\n", "utf-8");
await writeFile(
  join(resultsDir, isRerun ? "retry-result.json" : "initial-result.json"),
  JSON.stringify({
    uuid: isRerun ? "retry-result" : "initial-result",
    historyId: "quality-gate-rerun",
    name: "recovers after rerun",
    fullName: "Quality Gate Suite > recovers after rerun",
    status: isRerun ? "passed" : "failed",
    start: isRerun ? 3 : 1,
    stop: isRerun ? 4 : 2
  }),
  "utf-8"
);

if (isRerun) {
  await writeFile(
    join(resultsDir, "remaining-result.json"),
    JSON.stringify({
      uuid: "remaining-result",
      historyId: "remaining-result",
      name: "runs during the full rerun",
      fullName: "Quality Gate Suite > runs during the full rerun",
      status: "passed",
      start: 5,
      stop: 6
    }),
    "utf-8"
  );
}

await new Promise((resolve) => setTimeout(resolve, isRerun ? 2500 : 30000));
`.trimStart();
    let stdout = "";
    let stderr = "";

    await step("prepare Quality Gate rerun fixture", async () => {
      await mkdir(resultsDir, { recursive: true });
      await writeFile(configPath, configSource, "utf-8");
      await writeFile(runnerPath, runnerSource, "utf-8");
      await attachment("Quality Gate rerun config", configSource, "text/plain");
      await attachment("Quality Gate rerun child process", runnerSource, "text/plain");
    });

    await step("run built command with Quality Gate rerun enabled", async () => {
      const result = await runCommand(process.execPath, [
        cliPath,
        "run",
        "--cwd",
        fixtureDir,
        "--config",
        configPath,
        "--rerun",
        "1",
        "--results-dir",
        resultsDir,
        "--",
        process.execPath,
        runnerPath,
      ]);

      stdout = result.stdout;
      stderr = result.stderr;
      await attachCommandOutput("Quality Gate rerun", result);
    });

    await step("verify full rerun scope and final success", async () => {
      const normalizedStdout = stripAnsi(stdout);
      const normalizedStderr = stripAnsi(stderr);
      const invocations = (await readFile(invocationsPath, "utf-8"))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              rerun?: string;
              testPlanPath?: string;
              testPlan?: {
                version: string;
                tests: { selector?: string; id?: string }[];
              };
            },
        );

      expect(normalizedStdout).not.toContain("skipping quality gate validation");
      expect(normalizedStdout).toContain("[QualityGate]: Fast-fail triggered: maxFailures; stopping attempt 1/2");
      expect(normalizedStdout).toContain("[AllureRun]: Attempt 1/2 stopped by Quality Gate");
      expect(normalizedStderr).toContain(
        "[AllureRerun]: Attempt 2/2: Quality Gate fast-fail interrupted the previous attempt; restarting full test process",
      );
      expect(normalizedStdout).toContain("[AllureRun]: Completed with exit code 0");
      expect(normalizedStdout).not.toContain("rerun number");
      expect(normalizedStdout).not.toContain("Quality Gate Suite > recovers after rerun");
      expect(invocations).toHaveLength(2);
      expect(invocations[0]).toEqual({});
      expect(invocations[1]?.rerun).toBe("0");
      expect(invocations[1]?.testPlanPath).toBeUndefined();
      expect(invocations[1]?.testPlan).toBeUndefined();
    });
  }, 240_000);

  it("reruns passed tests related to failed Quality Gate rules after a completed run", async () => {
    const fixtureDir = join(tempDir, "quality-gate-related-rerun");
    const resultsDir = join(fixtureDir, "allure-results");
    const outputDir = join(fixtureDir, "allure-report");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const runnerPath = join(fixtureDir, "runner.mjs");
    const invocationsPath = join(fixtureDir, "invocations.jsonl");
    const configSource = `
export default {
  output: ${JSON.stringify(outputDir)},
  qualityGate: {
    rules: [{ maxDuration: 100 }]
  }
};
`.trimStart();
    const runnerSource = `
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const resultsDir = ${JSON.stringify(resultsDir)};
const invocationsPath = ${JSON.stringify(invocationsPath)};
const testPlanPath = process.env.ALLURE_TESTPLAN_PATH;
const testPlan = testPlanPath ? JSON.parse(await readFile(testPlanPath, "utf-8")) : undefined;
const isRerun = testPlan !== undefined;

await appendFile(invocationsPath, JSON.stringify({ testPlanPath, testPlan }) + "\\n", "utf-8");
await writeFile(
  join(resultsDir, isRerun ? "retry-result.json" : "initial-result.json"),
  JSON.stringify({
    uuid: isRerun ? "duration-retry" : "duration-initial",
    historyId: "quality-gate-duration",
    name: "becomes fast enough after rerun",
    fullName: "Quality Gate Suite > becomes fast enough after rerun",
    status: "passed",
    start: isRerun ? 300 : 1,
    stop: isRerun ? 350 : 201
  }),
  "utf-8"
);

await new Promise((resolve) => setTimeout(resolve, 2500));
`.trimStart();
    let stderr = "";

    await step("prepare completed Quality Gate rerun fixture", async () => {
      await mkdir(resultsDir, { recursive: true });
      await writeFile(configPath, configSource, "utf-8");
      await writeFile(runnerPath, runnerSource, "utf-8");
    });

    await step("run built command with a non-fast Quality Gate", async () => {
      const result = await runCommand(process.execPath, [
        cliPath,
        "run",
        "--cwd",
        fixtureDir,
        "--config",
        configPath,
        "--rerun",
        "1",
        "--results-dir",
        resultsDir,
        "--",
        process.execPath,
        runnerPath,
      ]);

      stderr = result.stderr;
      await attachCommandOutput("completed Quality Gate rerun", result);
    });

    await step("verify related passed test uses a focused rerun", async () => {
      const invocations = (await readFile(invocationsPath, "utf-8"))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              testPlanPath?: string;
              testPlan?: {
                version: string;
                tests: { selector?: string; id?: string }[];
              };
            },
        );

      expect(stderr).toBe("");
      expect(invocations).toHaveLength(2);
      expect(invocations[0]).toEqual({});
      expect(invocations[1]?.testPlanPath).toEqual(expect.any(String));
      expect(isAbsolute(invocations[1]!.testPlanPath!)).toBe(true);
      expect(invocations[1]?.testPlan).toEqual({
        version: "1.0",
        excludedTests: [],
        tests: [{ selector: "Quality Gate Suite > becomes fast enough after rerun" }],
      });
    });
  }, 240_000);

  it.each(["dump", "report"])(
    "preserves earlier attachments when reruns clean results (%s)",
    async (mode) => {
      const fixtureDir = join(tempDir, `cleaning-reruns-${mode}`);
      const resultsDir = join(fixtureDir, "allure-results");
      const configPath = join(fixtureDir, "allurerc.json");
      const runnerPath = join(fixtureDir, "runner.mjs");
      const pluginPath = join(fixtureDir, "probe.mjs");
      const observedPath = join(fixtureDir, "observed.json");
      const dumpPath = join(fixtureDir, "dump");
      let stderr = "";
      const expectedFiles = [
        "test-attachment.bin",
        "fixture-attachment.txt",
        "global-attachment.txt",
        "attempt-0-attachment.txt",
        "attempt-1-attachment.txt",
        "attempt-2-attachment.txt",
        "shared-attachment.txt",
      ];
      const expectedContents: Record<string, Buffer> = {
        ...Object.fromEntries(expectedFiles.map((name) => [name, Buffer.from(`body of ${name}`)])),
        "test-attachment.bin": Buffer.from([0, 1, 127, 128, 255]),
        "shared-attachment.txt": Buffer.from("shared payload 2"),
      };
      const runnerSource = `
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const resultsDir = ${JSON.stringify(resultsDir)};
const attempt = process.env.ALLURE_RERUN === undefined ? 0 : Number(process.env.ALLURE_RERUN) + 1;
const writeJson = (name, value) => writeFile(join(resultsDir, name), JSON.stringify(value));
const link = (source) => ({
  name: source, source, type: source.endsWith(".bin") ? "application/octet-stream" : "text/plain"
});

if (attempt > 0) {
  const plan = JSON.parse(await readFile(process.env.ALLURE_TESTPLAN_PATH, "utf8"));
  if (JSON.stringify(plan.tests) !== JSON.stringify([{ selector: "suite.retry" }])) {
    throw new Error("Unexpected retry selection: " + JSON.stringify(plan));
  }
  await rm(resultsDir, { recursive: true });
}
await mkdir(resultsDir, { recursive: true });

if (attempt === 0) {
  for (const name of ${JSON.stringify(expectedFiles.slice(0, 3))}) {
    await writeFile(join(resultsDir, name), name.endsWith(".bin") ? Buffer.from([0, 1, 127, 128, 255]) : "body of " + name);
  }
  await writeJson("passed-result.json", {
    uuid: "passed", name: "passed", fullName: "suite.passed", status: "passed",
    attachments: [link("test-attachment.bin")]
  });
  await writeJson("setup-container.json", {
    uuid: "setup", children: ["passed"],
    befores: [{ name: "setup", status: "passed", attachments: [link("fixture-attachment.txt")] }]
  });
  await writeJson("run-globals.json", { attachments: [link("global-attachment.txt")] });
}
const name = "attempt-" + attempt + "-attachment.txt";
await writeFile(join(resultsDir, name), "body of " + name);
await writeFile(join(resultsDir, "shared-attachment.txt"), "shared payload " + attempt);
await writeJson("retry-" + attempt + "-result.json", {
  uuid: "retry-" + attempt, name: "retry", fullName: "suite.retry",
  status: attempt < 2 ? "failed" : "passed", start: attempt * 10 + 1, stop: attempt * 10 + 2,
  attachments: [link(name), link("shared-attachment.txt")]
});
process.exitCode = attempt < 2 ? 1 : 0;
`.trimStart();
      const pluginSource = `
import { writeFile } from "node:fs/promises";
export default class {
  async done(context, store) {
    const observed = [];
    for (const attachment of await store.allAttachments()) {
      const content = await store.attachmentContentById(attachment.id);
      if (!content) continue;
      observed.push({
        name: attachment.originalFileName,
        body: (await content.asBuffer())?.toString("base64"),
        path: content.path
      });
    }
    await writeFile(${JSON.stringify(observedPath)}, JSON.stringify(observed));
  }
}
`.trimStart();

      await step("prepare a runner that deletes all earlier results on every retry", async () => {
        await mkdir(fixtureDir, { recursive: true });
        await writeFile(runnerPath, runnerSource);
        await writeFile(pluginPath, pluginSource);
        await writeJson(configPath, {
          output: join(fixtureDir, "report"),
          plugins: { probe: { import: pluginPath } },
        });
        await attachment("cleaning retry runner", runnerSource, "text/plain");
      });

      await step("run three attempts through the built CLI", async () => {
        const result = await runCommandWithExitCode(process.execPath, [
          cliPath,
          "run",
          "--cwd",
          fixtureDir,
          "--config",
          configPath,
          "--rerun",
          "2",
          "--results-dir",
          resultsDir,
          ...(mode === "dump" ? ["--dump", dumpPath] : []),
          "--",
          process.execPath,
          runnerPath,
        ]);
        await attachCommandOutput("cleaning retries", result);
        stderr = result.stderr;
        expect(result.exitCode).toBe(0);
        expect(stripAnsi(result.stdout)).toContain("Attempt 3/3 finished with code 0");
      });

      await step("verify test, fixture, global and retry attachment bytes survive cleanup", async () => {
        if (mode === "dump") {
          const zip = new AdmZip(`${dumpPath}.zip`);
          const attachments = JSON.parse(zip.readAsText("attachments.json")) as Record<
            string,
            { id: string; originalFileName: string; missed?: boolean; used?: boolean }
          >;
          for (const name of expectedFiles) {
            const record = Object.values(attachments).find((entry) => entry.originalFileName === name && entry.used);
            expect(record, name).toBeDefined();
            expect(record?.missed, name).toBe(false);
            expect(zip.readFile(record!.id)).toEqual(expectedContents[name]);
          }
        } else {
          const observed = JSON.parse(await readFile(observedPath, "utf8")) as {
            name: string;
            body: string;
            path?: string;
          }[];
          await attachment(
            "attachment content observed by the report plugin",
            JSON.stringify(observed),
            "application/json",
          );
          for (const name of expectedFiles) {
            expect(observed).toContainEqual(
              expect.objectContaining({ name, body: expectedContents[name].toString("base64") }),
            );
          }
          const cached = observed.filter(({ path }) => path?.includes("allure-run-attachments-"));
          expect(cached).toHaveLength(5);
          for (const { path } of cached) {
            expect(await pathExists(path!)).toBe(false);
          }
        }
        expect(stderr).toBe("");
      });
    },
    240_000,
  );

  it("prints quality gate results from the built log command after test results", async () => {
    const fixtureDir = join(tempDir, "log-quality-gates");
    const resultsDir = join(fixtureDir, "allure-results");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const failedResultPath = join(resultsDir, "failed-result.json");
    const configSource = `
export default {
  qualityGate: {
    rules: [{ maxFailures: 0 }, { minTestsCount: 1 }]
  }
};
`.trimStart();
    const failedResult = {
      uuid: "failed-result",
      historyId: "failed-history",
      name: "Failed test",
      fullName: "Quality Gate Suite > Failed test",
      status: "failed",
      start: 1,
      stop: 2,
    };
    let stdout = "";
    let stderr = "";
    let allStdout = "";
    let allStderr = "";
    let disabledStdout = "";
    let disabledStderr = "";

    await step("prepare log quality gate fixture", async () => {
      await mkdir(resultsDir, { recursive: true });
      await writeFile(configPath, configSource, "utf-8");
      await writeJson(failedResultPath, failedResult);
      await attachment("log quality gate config", configSource, "text/plain");
    });

    await step("run built log command with default quality gate results", async () => {
      const result = await runCommand(process.execPath, [
        cliPath,
        "log",
        "--cwd",
        fixtureDir,
        "--config",
        configPath,
        resultsDir,
      ]);

      stdout = stripAnsi(result.stdout);
      stderr = result.stderr;
      await attachCommandOutput("log with quality gates", result);
    });

    await step("run built log command with all quality gate results", async () => {
      const result = await runCommand(
        process.execPath,
        [cliPath, "log", "--cwd", fixtureDir, "--config", configPath, "--all-quality-gate-results", resultsDir],
        {
          env: {
            FORCE_COLOR: "1",
          },
        },
      );

      allStdout = result.stdout;
      allStderr = result.stderr;
      await attachCommandOutput("log with all quality gates", result);
    });

    await step("run built log command with quality gate results disabled", async () => {
      const result = await runCommand(process.execPath, [
        cliPath,
        "log",
        "--cwd",
        fixtureDir,
        "--config",
        configPath,
        "--no-quality-gate-results",
        resultsDir,
      ]);

      disabledStdout = stripAnsi(result.stdout);
      disabledStderr = result.stderr;
      await attachCommandOutput("log without quality gates", result);
    });

    await step("verify default quality gate output prints only failures after tests", async () => {
      expect(stderr).toBe("");
      expect(stdout).toContain("Failed test");
      expect(stdout).toContain("Total tests: 1");
      expect(stdout).toContain("Tests: 1 failed");
      expect(stdout).toContain("Quality gates");
      expect(stdout).toContain("⨯ maxFailures");
      expect(stdout).toContain("The number of failed tests 1 exceeds the allowed threshold value 0");
      expect(stdout).toContain("Quality gates: 1 failed");
      expect(stdout).not.toContain("✓ minTestsCount");
      expect(stdout).not.toContain("The total number of tests 1 meets the expected threshold value 1");
      expect(stdout.indexOf("Tests: 1 failed")).toBeLessThan(stdout.indexOf("Quality gates"));
    });

    await step("verify all quality gate output includes successes after failures", async () => {
      const allStdoutWithoutAnsi = stripAnsi(allStdout);

      expect(allStderr).toBe("");
      expect(allStdoutWithoutAnsi).toContain("Quality gates");
      expect(allStdoutWithoutAnsi).toContain("⨯ maxFailures");
      expect(allStdoutWithoutAnsi).toContain("The number of failed tests 1 exceeds the allowed threshold value 0");
      expect(allStdoutWithoutAnsi).toContain("✓ minTestsCount");
      expect(allStdoutWithoutAnsi).toContain("The total number of tests 1 meets the expected threshold value 1");
      expect(allStdoutWithoutAnsi.indexOf("maxFailures")).toBeLessThan(allStdoutWithoutAnsi.indexOf("minTestsCount"));
      expect(allStdoutWithoutAnsi).toContain("Quality gates: 1 passed | 1 failed");
      expect(allStdout).toContain("\u001B[31m⨯\u001B[39m maxFailures");
      expect(allStdout).toContain("\u001B[32m✓\u001B[39m minTestsCount");
      expect(allStdout).toContain("\u001B[31mThe number of failed tests ");
      expect(allStdout).toContain("\u001B[32mThe total number of tests ");
    });

    await step("verify disabled quality gate output hides the section", async () => {
      expect(disabledStdout).toContain("Tests: 1 failed");
      expect(disabledStdout).not.toContain("Quality gates");
      expect(disabledStdout).not.toContain("maxFailures");
      expect(disabledStdout).not.toContain("minTestsCount");
      expect(disabledStderr).toBe("");
    });
  }, 240_000);

  it("runs the built agent command with default human report output", async () => {
    const fixtureDir = join(tempDir, "built-agent");
    const homeDir = join(fixtureDir, "home");
    const outputDir = join(fixtureDir, "agent-output");
    const reportDir = join(fixtureDir, "report");
    const expectationsPath = join(fixtureDir, "expected.yaml");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const emitResultsPath = join(fixtureDir, "emit-results.mjs");
    const expectationsSource = `goal: Validate built CLI agent command
task_id: cli-agent-integration
expected:
  environments:
    - default
notes:
  - The agent command should generate the default single-file human report but ignore configured export plugins.
`;
    const configSource = `
export default {
  name: "CLI Agent Report",
  output: ${JSON.stringify(reportDir)},
  plugins: {
    awesome: {
      options: {
        reportName: "CLI Agent Report"
      }
    },
    dashboard: {
      options: {
        reportName: "CLI Agent Dashboard"
      }
    },
    testops: {
      options: {}
    }
  }
};
`.trimStart();
    const emitResultsSource = `
import { cp, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const fixture = process.argv[2];
const outDir = join(process.cwd(), "allure-results");

await mkdir(outDir, { recursive: true });
await cp(fixture, join(outDir, \`\${randomUUID()}-result.json\`));
console.log("emitted simple result");
`.trimStart();

    let expectedStateDir = "";
    let stdout = "";
    let stderr = "";
    let latestStdout = "";
    let latestStderr = "";
    let stateDirStdout = "";
    let stateDirStderr = "";

    await step("prepare built agent fixture", async () => {
      await mkdir(fixtureDir, { recursive: true });
      expectedStateDir = join(tmpdir(), "allure-agent-state");
      await writeFile(expectationsPath, expectationsSource, "utf-8");
      await writeFile(configPath, configSource, "utf-8");
      await writeFile(emitResultsPath, emitResultsSource, "utf-8");
      await attachment(
        "fixture paths",
        JSON.stringify({ fixtureDir, outputDir, expectationsPath, expectedStateDir }, null, 2),
        "application/json",
      );
    });

    await step("run built agent command and state commands", async () => {
      const runResult = await runCommand(
        process.execPath,
        [
          cliPath,
          "agent",
          "--config",
          configPath,
          "--cwd",
          fixtureDir,
          "--output",
          outputDir,
          "--expectations",
          expectationsPath,
          "--",
          "node",
          emitResultsPath,
          simpleResultFixture,
        ],
        {
          env: {
            HOME: homeDir,
          },
        },
      );
      stdout = runResult.stdout;
      stderr = runResult.stderr;
      await attachCommandOutput("agent command", runResult);

      const latestResult = await runCommand(process.execPath, [cliPath, "agent", "latest", "--cwd", fixtureDir], {
        env: {
          HOME: homeDir,
        },
      });
      latestStdout = latestResult.stdout;
      latestStderr = latestResult.stderr;
      await attachCommandOutput("agent latest", latestResult);

      const stateDirResult = await runCommand(process.execPath, [cliPath, "agent", "state-dir", "--cwd", fixtureDir], {
        env: {
          HOME: homeDir,
        },
      });
      stateDirStdout = stateDirResult.stdout;
      stateDirStderr = stateDirResult.stderr;
      await attachCommandOutput("agent state-dir", stateDirResult);
    });

    await step("verify built agent output contract", async () => {
      await expect(stat(join(outputDir, "index.md"))).resolves.toBeTruthy();
      await expect(stat(join(outputDir, "AGENTS.md"))).resolves.toBeTruthy();
      await expect(stat(join(outputDir, "manifest", "run.json"))).resolves.toBeTruthy();
      await expect(stat(join(outputDir, "manifest", "tests.jsonl"))).resolves.toBeTruthy();
      await expect(stat(join(outputDir, "manifest", "findings.jsonl"))).resolves.toBeTruthy();
      await expect(stat(join(outputDir, "manifest", "human-report.json"))).resolves.toBeTruthy();
      await expect(stat(join(outputDir, "awesome", "index.html"))).resolves.toBeTruthy();

      const runManifest = JSON.parse(await readFile(join(outputDir, "manifest", "run.json"), "utf-8")) as {
        command: string | null;
        expectations_present: boolean;
        paths: {
          expected_manifest: string | null;
          human_report_manifest: string | null;
          process_logs: {
            stdout: string | null;
            stderr: string | null;
          };
        };
        human_report: {
          mode: string;
          status: string;
          result_count: number | null;
          threshold: number;
          path: string | null;
          reports: Array<{ plugin_id: string; path: string }>;
        } | null;
      };
      const humanReportManifest = JSON.parse(
        await readFile(join(outputDir, "manifest", "human-report.json"), "utf-8"),
      ) as NonNullable<typeof runManifest.human_report>;
      const agentsGuide = await readFile(join(outputDir, "AGENTS.md"), "utf-8");
      const indexMarkdown = await readFile(join(outputDir, "index.md"), "utf-8");
      const findingsContent = await readFile(join(outputDir, "manifest", "findings.jsonl"), "utf-8");

      expect(runManifest.command).toBe(`node ${emitResultsPath} ${simpleResultFixture}`);
      expect(runManifest.expectations_present).toBe(true);
      expect(runManifest.paths.expected_manifest).toBe("manifest/expected.json");
      expect(runManifest.paths.human_report_manifest).toBe("manifest/human-report.json");
      expect(runManifest.paths.process_logs).toEqual({
        stdout: `artifacts/global/${formatProcessLogAttachmentName(`node ${emitResultsPath} ${simpleResultFixture}`, "stdout")}`,
        stderr: null,
      });
      expect(runManifest.human_report).toEqual(humanReportManifest);
      expect(humanReportManifest).toEqual(
        expect.objectContaining({
          mode: "auto",
          status: "generated",
          result_count: 1,
          threshold: 1000,
          path: "awesome/index.html",
          reports: [{ plugin_id: "awesome", path: "awesome/index.html" }],
        }),
      );
      expect(agentsGuide).toContain("## Command Task Map");
      expect(agentsGuide).toContain("manifest/run.json");
      expect(indexMarkdown).toContain("## Human Report");
      expect(indexMarkdown).toContain("- Status: generated");
      expect(indexMarkdown).toContain("- Path: [awesome/index.html](awesome/index.html)");
      expect(await pathExists(join(outputDir, "project"))).toBe(false);
      expect(findingsContent).not.toContain('"check_name":"missing-global-logs"');
      expect(await pathExists(join(outputDir, "dashboard"))).toBe(false);
      expect(stdout).toContain(`node ${emitResultsPath} ${simpleResultFixture}`);
      expect(stdout).toContain(`agent output: ${outputDir}`);
      // The post-run summary links the index and reports expectation status (no streamed test output).
      expect(stdout).toContain(join(outputDir, "index.md"));
      expect(stdout).toContain("expectations: matched");
      // The test command's own stdout is captured into the agent artifacts, not echoed to the terminal.
      const globalArtifactsDir = join(outputDir, "artifacts", "global");
      const globalArtifactNames = await readdir(globalArtifactsDir);
      const stdoutArtifactName = formatProcessLogAttachmentName(
        `node ${emitResultsPath} ${simpleResultFixture}`,
        "stdout",
      );
      expect(globalArtifactNames).toContain(stdoutArtifactName);
      expect(await readFile(join(globalArtifactsDir, stdoutArtifactName), "utf-8")).toContain("emitted simple result");
      expect(stdout).not.toContain("process finished with code");
      expect(stdout).not.toContain("exit code ");
      expect(stdout).not.toContain("[DEP0190]");
      expect(stdout).not.toContain("NO_COLOR");
      expect(stderr).not.toContain("[DEP0190]");
      expect(stderr).not.toContain("NO_COLOR");
      expect(stderr).not.toContain("Allure TestOps");
      expect(latestStdout).toContain(`agent output: ${outputDir}`);
      expect(latestStdout).toContain(`agent index: ${join(outputDir, "index.md")}`);
      expect(latestStderr).toBe("");
      expect(stateDirStdout.trim()).toBe(expectedStateDir);
      expect(stateDirStderr).toBe("");
    });
  }, 240_000);

  it("runs agent mode with --expect-test to require a newly added test", async () => {
    const fixtureDir = join(tempDir, "agent-expect-test");
    const homeDir = join(fixtureDir, "home");
    const outputDir = join(fixtureDir, "agent-output");
    const reportDir = join(fixtureDir, "report");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const emitResultsPath = join(fixtureDir, "emit-new-test-result.mjs");
    const resultFixturePath = join(fixtureDir, "new-test-result.json");
    const expectedFullName = "agent flow reports the newly added test";
    const configSource = `
export default {
  name: "CLI Agent Expect Test Report",
  output: ${JSON.stringify(reportDir)}
};
`.trimStart();
    const emitResultsSource = `
import { cp, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const fixture = process.argv[2];
const outDir = join(process.cwd(), "allure-results");

await mkdir(outDir, { recursive: true });
await cp(fixture, join(outDir, \`\${randomUUID()}-result.json\`));
console.log("emitted newly added test result");
console.error("emitted newly added test diagnostic");
`.trimStart();

    let stdout = "";
    let stderr = "";

    await step("prepare new test fixture", async () => {
      await mkdir(fixtureDir, { recursive: true });
      const baseResult = JSON.parse(await readFile(simpleResultFixture, "utf-8")) as Record<string, unknown>;
      const expectedResult = {
        ...baseResult,
        uuid: "agent-expect-test-uuid",
        retryHash: "agent-expect-test-history",
        name: "reports the newly added test",
        fullName: expectedFullName,
        status: "passed",
        labels: [
          { name: "suite", value: "agent flow" },
          { name: "feature", value: "expect-test" },
        ],
      };

      await writeFile(configPath, configSource, "utf-8");
      await writeFile(emitResultsPath, emitResultsSource, "utf-8");
      await writeJson(resultFixturePath, expectedResult);
      await attachment(
        "expect-test fixture",
        JSON.stringify({ fixtureDir, outputDir, expectedFullName }, null, 2),
        "application/json",
      );
    });

    await step("run built agent command with expected full test name", async () => {
      const runResult = await runCommand(
        process.execPath,
        [
          cliPath,
          "agent",
          "--config",
          configPath,
          "--cwd",
          fixtureDir,
          "--output",
          outputDir,
          "--goal",
          "Validate newly added test is reported",
          "--expect-tests",
          "1",
          "--expect-test",
          expectedFullName,
          "--",
          "node",
          emitResultsPath,
          resultFixturePath,
        ],
        {
          env: {
            HOME: homeDir,
          },
        },
      );

      stdout = runResult.stdout;
      stderr = runResult.stderr;
      await attachCommandOutput("agent expect-test", runResult);
    });

    await step("verify expect-test output", async () => {
      const expectedManifest = JSON.parse(await readFile(join(outputDir, "manifest", "expected.json"), "utf-8")) as {
        expected: {
          full_names?: string[];
          test_count?: number;
        };
      };
      const runManifest = JSON.parse(await readFile(join(outputDir, "manifest", "run.json"), "utf-8")) as {
        expectations_present: boolean;
      };
      const tests = (await readFile(join(outputDir, "manifest", "tests.jsonl"), "utf-8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { full_name: string });
      const findingsContent = await readFile(join(outputDir, "manifest", "findings.jsonl"), "utf-8");
      const indexMarkdown = await readFile(join(outputDir, "index.md"), "utf-8");

      expect(runManifest.expectations_present).toBe(true);
      expect(expectedManifest.expected.test_count).toBe(1);
      expect(expectedManifest.expected.full_names).toEqual([expectedFullName]);
      expect(tests).toEqual([
        expect.objectContaining({
          full_name: expectedFullName,
        }),
      ]);
      expect(findingsContent).not.toContain('"check_name":"missing-global-logs"');
      expect(indexMarkdown).toContain(expectedFullName);
      expect(stdout).toContain("expectations: matched");
      const globalArtifactsDir = join(outputDir, "artifacts", "global");
      const globalArtifactNames = await readdir(globalArtifactsDir);
      const stdoutArtifactName = formatProcessLogAttachmentName(
        `node ${emitResultsPath} ${resultFixturePath}`,
        "stdout",
      );
      const stderrArtifactName = formatProcessLogAttachmentName(
        `node ${emitResultsPath} ${resultFixturePath}`,
        "stderr",
      );
      expect(globalArtifactNames).toEqual(expect.arrayContaining([stdoutArtifactName, stderrArtifactName]));
      expect(await readFile(join(globalArtifactsDir, stdoutArtifactName), "utf-8")).toContain(
        "emitted newly added test result",
      );
      expect(await readFile(join(globalArtifactsDir, stderrArtifactName), "utf-8")).toContain(
        "emitted newly added test diagnostic",
      );
      expect(stderr).toBe("");
    });
  }, 240_000);

  it("supports agent select and rerun-from with the default review preset", async () => {
    const fixtureDir = join(tempDir, "agent-select-rerun");
    const homeDir = join(fixtureDir, "home");
    const previousOutputDir = join(fixtureDir, "previous-agent-output");
    const outputDir = join(fixtureDir, "agent-output");
    const reportDir = join(fixtureDir, "report");
    const configPath = join(fixtureDir, "allurerc.mjs");
    const emitResultsPath = join(fixtureDir, "emit-plan-results.mjs");
    const fixturesManifestPath = join(fixtureDir, "fixtures.json");
    const selectedTestPlanPath = join(fixtureDir, "selected-testplan.json");
    const featureAFixturePath = join(fixtureDir, "feature-a-result.json");
    const featureBFixturePath = join(fixtureDir, "feature-b-result.json");
    const previousManifestDir = join(previousOutputDir, "manifest");
    const configSource = `
export default {
  name: "CLI Agent Select Report",
  output: ${JSON.stringify(reportDir)},
  plugins: {
    awesome: {
      options: {
        reportName: "CLI Agent Select Report"
      }
    }
  }
};
`.trimStart();
    const emitResultsSource = `
import { cp, mkdir, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const fixtures = JSON.parse(await readFile(process.argv[2], "utf-8"));
const outDir = join(process.cwd(), "allure-results");
const testPlanPath = process.env.ALLURE_TESTPLAN_PATH;
const testPlan = testPlanPath ? JSON.parse(await readFile(testPlanPath, "utf-8")) : { tests: [] };
const selectors = new Set(testPlan.tests.flatMap((entry) => (entry.selector ? [entry.selector] : [])));

await mkdir(outDir, { recursive: true });

for (const fixture of fixtures) {
  if (selectors.size && !selectors.has(fixture.selector)) {
    continue;
  }

  await cp(fixture.file, join(outDir, \`\${randomUUID()}-result.json\`));
}

console.log(\`selected selectors: \${Array.from(selectors).join(",")}\`);
`.trimStart();

    await step("prepare previous agent output and rerun fixtures", async () => {
      await mkdir(previousManifestDir, { recursive: true });
      await writeFile(configPath, configSource, "utf-8");
      await writeFile(emitResultsPath, emitResultsSource, "utf-8");

      const baseResult = JSON.parse(await readFile(simpleResultFixture, "utf-8")) as Record<string, unknown>;
      const featureAResult = {
        ...baseResult,
        uuid: "feature-a-uuid",
        retryHash: "feature-a-history",
        name: "feature A",
        fullName: "suite feature A",
        status: "passed",
        labels: [
          { name: "suite", value: "suite" },
          { name: "feature", value: "checkout" },
          { name: "priority", value: "high" },
        ],
      };
      const featureBResult = {
        ...baseResult,
        uuid: "feature-b-uuid",
        retryHash: "feature-b-history",
        name: "feature B",
        fullName: "suite feature B",
        status: "passed",
        labels: [
          { name: "suite", value: "suite" },
          { name: "feature", value: "payments" },
          { name: "priority", value: "low" },
        ],
      };

      await writeJson(featureAFixturePath, featureAResult);
      await writeJson(featureBFixturePath, featureBResult);
      await writeJson(fixturesManifestPath, [
        {
          selector: "suite feature A",
          file: featureAFixturePath,
        },
        {
          selector: "suite feature B",
          file: featureBFixturePath,
        },
      ]);

      await writeJson(join(previousManifestDir, "run.json"), {
        schema_version: "allure-agent-output/v1",
        report_uuid: "previous-report",
        generated_at: "2026-04-15T18:00:00.000Z",
        command: "node prior-run",
        actual_exit_code: 0,
        original_exit_code: 0,
        exit_code: {
          original: 0,
          actual: 0,
        },
        summary: {
          stats: {
            total: 2,
            failed: 1,
            broken: 0,
            skipped: 0,
            unknown: 0,
            passed: 1,
          },
          duration_ms: {
            total: 10,
            average: 5,
            max: 5,
          },
          environments: [
            {
              environmentId: "default",
              total: 2,
              failed: 1,
              broken: 0,
              skipped: 0,
              unknown: 0,
              passed: 1,
            },
          ],
        },
        paths: {
          index_md: "index.md",
          agents_md: "AGENTS.md",
          tests_manifest: "manifest/tests.jsonl",
          findings_manifest: "manifest/findings.jsonl",
          expected_manifest: null,
          process_logs: {
            stdout: null,
            stderr: null,
          },
        },
        expectations_present: false,
        check_summary: {
          total: 1,
          countsBySeverity: {
            high: 1,
            warning: 0,
            info: 0,
          },
          countsByCategory: {
            bootstrap: 0,
            scope: 0,
            metadata: 0,
            evidence: 1,
            smells: 0,
          },
        },
        agent_context: {
          agent_name: null,
          loop_id: null,
          task_id: null,
          conversation_id: null,
        },
      });
      await writeJsonl(join(previousManifestDir, "tests.jsonl"), [
        {
          environment_id: "default",
          retry_hash: "feature-a-history",
          test_result_id: "feature-a-tr",
          full_name: "suite feature A",
          package: "suite",
          labels: [
            { name: "feature", value: "checkout" },
            { name: "priority", value: "high" },
          ],
          status: "failed",
          duration_ms: 5,
          retries: 0,
          flaky: false,
          scope_match: "match",
          finding_counts: {
            total: 1,
            high: 1,
            warning: 0,
            info: 0,
          },
          markdown_path: "tests/default/feature-a.md",
          assets_dir: "tests/default/feature-a.assets",
        },
        {
          environment_id: "default",
          retry_hash: "feature-b-history",
          test_result_id: "feature-b-tr",
          full_name: "suite feature B",
          package: "suite",
          labels: [
            { name: "feature", value: "payments" },
            { name: "priority", value: "low" },
          ],
          status: "passed",
          duration_ms: 5,
          retries: 0,
          flaky: false,
          scope_match: "match",
          finding_counts: {
            total: 0,
            high: 0,
            warning: 0,
            info: 0,
          },
          markdown_path: "tests/default/feature-b.md",
          assets_dir: "tests/default/feature-b.assets",
        },
      ]);
      await writeJsonl(join(previousManifestDir, "findings.jsonl"), [
        {
          finding_id: "finding-feature-a",
          subject: "tests/default/feature-a.md",
          severity: "high",
          category: "evidence",
          check_name: "insufficient-expected-steps",
          message: "Feature A needs focused rerun coverage",
          explanation: "Feature A should be the only review-targeted rerun candidate.",
          evidence_paths: [],
          remediation_hint: "Rerun only feature A.",
        },
      ]);
      await attachment(
        "previous run summary",
        JSON.stringify({ previousOutputDir, selected: "suite feature A", skipped: "suite feature B" }, null, 2),
        "application/json",
      );
    });

    let selectStdout = "";
    let selectStderr = "";
    let selectFileStdout = "";
    let selectFileStderr = "";
    let stdout = "";
    let stderr = "";

    await step("select tests and rerun built agent command", async () => {
      const selectResult = await runCommand(
        process.execPath,
        [cliPath, "agent", "select", "--from", previousOutputDir],
        {
          env: {
            HOME: homeDir,
          },
        },
      );
      selectStdout = selectResult.stdout;
      selectStderr = selectResult.stderr;
      await attachCommandOutput("agent select", selectResult);

      const selectFileResult = await runCommand(
        process.execPath,
        [cliPath, "agent", "select", "--from", previousOutputDir, "--output", selectedTestPlanPath],
        {
          env: {
            HOME: homeDir,
          },
        },
      );
      selectFileStdout = selectFileResult.stdout;
      selectFileStderr = selectFileResult.stderr;
      await attachCommandOutput("agent select output file", selectFileResult);

      const runResult = await runCommand(
        process.execPath,
        [
          cliPath,
          "agent",
          "--config",
          configPath,
          "--cwd",
          fixtureDir,
          "--output",
          outputDir,
          "--rerun-from",
          previousOutputDir,
          "--",
          "node",
          emitResultsPath,
          fixturesManifestPath,
        ],
        {
          env: {
            HOME: homeDir,
          },
        },
      );
      stdout = runResult.stdout;
      stderr = runResult.stderr;
      await attachCommandOutput("agent rerun-from", runResult);
    });

    await step("verify selected rerun output", async () => {
      expect(JSON.parse(selectStdout)).toEqual({
        version: "1.0",
        excludedTests: [],
        tests: [
          {
            selector: "suite feature A",
          },
        ],
      });
      expect(selectStderr).toBe("");
      expect(JSON.parse(await readFile(selectedTestPlanPath, "utf-8"))).toEqual({
        version: "1.0",
        excludedTests: [],
        tests: [
          {
            selector: "suite feature A",
          },
        ],
      });
      expect(selectFileStdout).toContain(`agent testplan: ${selectedTestPlanPath}`);
      expect(selectFileStdout).toContain(`agent selection source: ${previousOutputDir}`);
      expect(selectFileStdout).toContain("agent selection preset: review");
      expect(selectFileStdout).toContain("agent selection tests: 1");
      expect(selectFileStderr).toBe("");
      // The rerun prints its summary to the terminal, but the command's own stdout is captured into
      // the agent artifacts rather than echoed.
      expect(stdout).toContain("Allure agent:");
      const globalArtifactsDir = join(outputDir, "artifacts", "global");
      const globalArtifactNames = await readdir(globalArtifactsDir);
      const stdoutArtifactName = globalArtifactNames.find((name) => /stdout/i.test(name));

      if (stdoutArtifactName) {
        const capturedStdout = await readFile(join(globalArtifactsDir, stdoutArtifactName), "utf-8");
        expect(capturedStdout).toContain("selected selectors: suite feature A");
      }
      expect(stderr).toBe("");

      const selectedTests = (await readFile(join(outputDir, "manifest", "tests.jsonl"), "utf-8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { full_name: string });

      expect(selectedTests).toEqual([
        expect.objectContaining({
          full_name: "suite feature A",
        }),
      ]);
    });
  }, 240_000);

  it("checks for updates through the built CLI and accepts the notifier opt-out", async () => {
    const fixtureDir = join(tempDir, "update-notifier");
    const resultsDir = join(fixtureDir, "allure-results");
    const preloadPath = join(fixtureDir, "interactive.mjs");

    await step("prepare an isolated interactive CLI and a deterministic npm response", async () => {
      await mkdir(resultsDir, { recursive: true });
      // Only emulate the terminal and network. The CLI, parser, and notifier are real.
      await writeFile(
        preloadPath,
        [
          'Object.defineProperty(process.stderr, "isTTY", { value: true });',
          'globalThis.fetch = async (url) => { if (url !== "https://registry.npmjs.org/allure/latest") throw new Error("Unexpected update URL"); process.stderr.write("test registry request\\n"); return { ok: true, json: async () => ({ version: "999.1.0" }) }; };',
          'for (const name of ["CI", "NODE_ENV", "NO_UPDATE_NOTIFIER", "npm_config_user_agent", "npm_execpath"]) delete process.env[name];',
        ].join("\n"),
        "utf8",
      );
    });

    await step("run the real command with the global opt-out", async () => {
      const result = await runCommand(process.execPath, [
        "--import",
        pathToFileURL(preloadPath).href,
        cliPath,
        "--no-update-notifier",
        "log",
        resultsDir,
        "--cwd",
        fixtureDir,
      ]);
      await attachCommandOutput("notifier disabled", result);
      expect(result.stdout).toContain("the report successfully generated");
      expect(result.stderr).not.toContain("Update available");
      expect(result.stderr).not.toContain("test registry request");
    });

    await step("run the same command in verbose mode with update notifications enabled", async () => {
      const result = await runCommand(process.execPath, [
        "--import",
        pathToFileURL(preloadPath).href,
        cliPath,
        "-v",
        "log",
        resultsDir,
        "--cwd",
        fixtureDir,
      ]);
      await attachCommandOutput("notifier enabled", result);
      expect(result.stdout).toContain("the report successfully generated");
      expect(result.stdout).not.toContain("Update available");
      expect(result.stderr).toContain("test registry request");
      expect(result.stderr).toContain("→ 999.1.0");
    });

    await step("quiet mode suppresses update checks and notifications", async () => {
      const result = await runCommand(process.execPath, [
        "--import",
        pathToFileURL(preloadPath).href,
        cliPath,
        "--quiet",
        "log",
        resultsDir,
        "--cwd",
        fixtureDir,
      ]);
      await attachCommandOutput("notifier quiet", result);
      expect(result.stderr).not.toContain("test registry request");
      expect(result.stderr).not.toContain("Update available");
    });
  }, 60_000);

  it.each(["pipe", "file"])(
    "preserves redirected output with --ignore-logs (%s)",
    async (destination) => {
      const fixtureDir = join(tempDir, `ignore-logs-${destination}`);
      const reportDir = join(fixtureDir, "report");
      await mkdir(fixtureDir, { recursive: true });
      const configPath = join(fixtureDir, "allurerc.mjs");
      const targetPath = join(fixtureDir, "target.mjs");
      const wrapperPath = join(fixtureDir, "redirect.mjs");
      await writeFile(configPath, `export default { output: ${JSON.stringify(reportDir)}, plugins: {} };\n`);
      await writeFile(
        targetPath,
        `
          import { readFileSync, fstatSync } from "node:fs";
          console.log(readFileSync(0, "utf8"));
          console.log("stdout-is-file:" + fstatSync(1).isFile());
          console.log("target-stdout-marker");
          console.error("target-stderr-marker");
        `,
      );
      const args = [
        cliPath,
        "run",
        "--config",
        configPath,
        "--cwd",
        fixtureDir,
        "--ignore-logs",
        "--",
        process.execPath,
        targetPath,
      ];
      await writeFile(
        wrapperPath,
        `
          import { spawnSync } from "node:child_process";
          import { openSync, closeSync, readFileSync } from "node:fs";
          delete process.env.ALLURE_CLI_ACTIVE_COMMAND;
          const file = ${JSON.stringify(join(fixtureDir, "stdout.log"))};
          const descriptor = ${JSON.stringify(destination)} === "file" ? openSync(file, "w") : null;
          const result = spawnSync(process.execPath, ${JSON.stringify(args)}, {
            stdio: ["pipe", descriptor ?? "pipe", "pipe"], input: "redirected-stdin-marker", encoding: "utf8", timeout: 30000,
          });
          if (descriptor !== null) closeSync(descriptor);
          if (result.error) throw result.error;
          console.log(JSON.stringify({ exitCode: result.status,
            stdout: descriptor === null ? result.stdout : readFileSync(file, "utf8"), stderr: result.stderr }));
        `,
      );

      const result = await runCommand(process.execPath, [wrapperPath], { timeout: 40_000 });

      const output = JSON.parse(result.stdout);
      await attachCommandOutput(`${destination} output`, output);

      await step("Verify redirected streams remain usable and separate", async () => {
        expect(output.exitCode).toBe(0);
        expect(output.stdout).toContain("target-stdout-marker");
        expect(output.stdout).toContain("redirected-stdin-marker");
        expect(output.stdout).toContain(`stdout-is-file:${destination === "file"}`);
        expect(output.stderr).toContain("target-stderr-marker");
        expect(output.stdout).not.toContain("target-stderr-marker");
        expect(output.stderr).not.toContain("target-stdout-marker");
      });

      await step("Verify the report is generated inside the fixture", async () => {
        expect(await pathExists(join(reportDir, "index.html"))).toBe(true);
      });
    },
    60_000,
  );

  it.skipIf(process.platform !== "win32").each([
    { scenario: "idle stdin", input: "", source: "", expected: "" },
    { scenario: "write-only output", input: "", source: "", expected: "" },
    {
      scenario: "console input",
      input: "console-input",
      source:
        'process.stdin.setEncoding("utf8"); await new Promise(resolve => process.stdin.once("data", value => { console.log(value.trim()); process.stdin.destroy(); resolve(); }));',
      expected: "console-input",
    },
    {
      scenario: "console input bytes",
      input: "caf\u00e9",
      source:
        'const chunks = []; await new Promise(resolve => process.stdin.on("data", chunk => { chunks.push(chunk); if (Buffer.concat(chunks).includes(10)) { process.stdin.destroy(); resolve(); } })); console.log("stdin-bytes:" + Buffer.concat(chunks).toString("hex"));',
      expected: "stdin-bytes:636166e90d0a",
    },
    {
      scenario: "console output bytes",
      input: "",
      source:
        "await Promise.all([process.stdout, process.stderr].map(stream => new Promise(resolve => stream.write(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]), resolve))));",
      expected: "caf\u00e9",
    },
    {
      scenario: "large output",
      input: "",
      source:
        'await Promise.all([process.stdout, process.stderr].map(stream => new Promise(resolve => stream.write("X".repeat(131072) + "\\n", resolve))));',
      expected: "",
    },
  ])(
    "preserves console stdout and stderr with --ignore-logs ($scenario)",
    async ({ scenario, input, source, expected }) => {
      const fixtureDir = join(tempDir, `ignore-logs-console-${scenario.replaceAll(" ", "-")}`);
      const reportDir = join(fixtureDir, "report");
      await mkdir(fixtureDir, { recursive: true });

      const configPath = join(fixtureDir, "allurerc.mjs");
      const scriptPath = join(fixtureDir, "run.mjs");
      const targetPath = join(fixtureDir, "target.mjs");
      const outputPath = join(fixtureDir, "console.json");
      const tracePath = join(fixtureDir, "console.trace.log");

      // Keep report generation isolated from other integration tests.
      await writeFile(configPath, `export default { output: ${JSON.stringify(reportDir)}, plugins: {} };\n`);

      // target.mjs: the final target script that writes to stdout and stderr
      //             if stdin is tested, create a marker file to indicate readiness for input.
      const targetContentPrefix = input
        ? `
            import { writeFileSync } from "node:fs";
            writeFileSync(${JSON.stringify(scriptPath + ".stdin-ready")}, "");
          `
        : "";
      const targetContent = `
        ${targetContentPrefix}
        ${source}
        console.log("target-stdout-marker");
        console.error("target-stderr-marker");
      `;
      await writeFile(targetPath, targetContent);

      const args = [
        cliPath,
        "-v",
        "run",
        "--config",
        configPath,
        "--cwd",
        fixtureDir,
        "--ignore-logs",
        "--",
        process.execPath,
        targetPath,
      ];

      // run.mjs: allows separating fixture/handle inheritance failures
      //  1. Removes ALLURE_CLI_ACTIVE_COMMAND to test the supervisor, not the nested Allure shortcut.
      //  2. Prints to stdout and stderr proving that the fixture has working handles and handle inheritance is correct.
      //  3. Delegates to allure bypassing complex Windows argument quoting rules.
      await writeFile(
        scriptPath,
        `
          delete process.env.ALLURE_CLI_ACTIVE_COMMAND;
          process.stdout.write("fixture-stdout-ready\\n");
          process.stderr.write("fixture-stderr-ready\\n");
          process.argv = [process.execPath, ...${JSON.stringify(args)}];
          await import(${JSON.stringify(pathToFileURL(cliPath).href)});
        `,
      );

      await step("Run --ignore-logs with separate real console output buffers", async () => {
        // We're running 'allure run' through PowerShell because we need WinAPI
        // to create separate console output buffers on Windows.
        // Capturing stdout/stderr through redirection would change console to pipes,
        // which cannot prove --ignore-logs actually works.
        type CommandError = Error & {
          code?: number | string | null;
          killed?: boolean;
          signal?: string | null;
          stderr?: string;
          stdout?: string;
        };
        let commandError: CommandError | undefined;
        let result: Awaited<ReturnType<typeof runCommand>> = { stdout: "", stderr: "" };
        try {
          result = await runCommand(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-ExecutionPolicy",
              "Bypass",
              "-File",
              join(commandsDir, "fixtures", "console-output.ps1"),
              process.execPath,
              scriptPath,
              outputPath,
              input,
              scenario === "write-only output" ? "write-only" : "read-write",
              tracePath,
            ],
            { timeout: 40_000, windowsHide: true },
          );
        } catch (error) {
          commandError = error as CommandError;
          result = {
            stdout: commandError.stdout ?? "",
            stderr: commandError.stderr ?? "",
          };
        }
        const trace = await readFile(tracePath, "utf8").catch(() => "<trace file was not created>");
        const diagnostics = [
          `code: ${String(commandError ? commandError.code : 0)}`,
          `signal: ${String(commandError?.signal ?? null)}`,
          `killed: ${String(commandError?.killed ?? false)}`,
          `stdout: ${result.stdout || "<empty>"}`,
          `stderr: ${result.stderr || "<empty>"}`,
          "trace:",
          trace,
        ].join("\n");

        console.error(`Console fixture diagnostics (${scenario}):\n${diagnostics}\n`);
        await attachment("console fixture diagnostics", diagnostics, "text/plain");
        if (commandError) {
          commandError.message += `\n\nConsole fixture timeout diagnostics:\n${diagnostics}`;
          commandError.stack = `${commandError.stack ?? commandError.message}\n\nConsole fixture timeout diagnostics:\n${diagnostics}`;
          throw commandError;
        }
      });

      // Read the output removing the BOM if present.
      const output = JSON.parse((await readFile(outputPath, "utf8")).replace(/^\uFEFF/, ""));
      await attachCommandOutput("console buffers", output);

      await step("Verify console handle access matches the scenario", async () => {
        const expectedError = scenario === "write-only output" ? 5 : 0;
        expect(output.stdoutModeError).toBe(expectedError);
        expect(output.stderrModeError).toBe(expectedError);
      });

      await step("Verify the fixture has working console stdout and stderr", async () => {
        // Failing would mean something is wrong with the PowerShell fixture or console handle inheritance.
        expect(output.stdout).toContain("fixture-stdout-ready");
        expect(output.stderr).toContain("fixture-stderr-ready");
      });

      await step("Verify target output reaches the matching console stream", async () => {
        expect(output.exitCode).toBe(0);

        // Verify the output produced by the target script reaches the correct console streams
        expect.soft(output.stdout).toContain("target-stdout-marker");
        expect.soft(output.stderr).toContain("target-stderr-marker");
        expect(output.stdout).not.toContain("target-stderr-marker");
        expect(output.stderr).not.toContain("target-stdout-marker");

        if (expected) {
          expect.soft(output.stdout).toContain(expected);
        }
        if (scenario === "console output bytes") {
          // The console must interpret 0xe9 using CP1252 on both output streams.
          expect.soft(output.stderr).toContain(expected);
        }
        if (scenario === "large output") {
          expect(output.stdout.match(/X/g)?.length).toBeGreaterThanOrEqual(131072);
          expect(output.stderr.match(/X/g)?.length).toBeGreaterThanOrEqual(131072);
        }
      });

      await step("Verify the report is generated inside the fixture", async () => {
        expect(await pathExists(join(reportDir, "index.html"))).toBe(true);
      });
    },
    60_000,
  );

  it("retains a viewer from an early rerun and removes stale assets only with clean", async () => {
    await feature("selective-directory-assets");
    const root = await mkdtemp(join(tmpdir(), "allure-selective-cli-"));
    const output = join(root, "report"),
      results = join(root, "allure-results");
    const configPath = join(root, "allurerc.mjs"),
      runner = join(root, "runner.mjs");
    const dump = join(root, "snapshot.zip");
    try {
      await mkdir(results);
      await writeFile(
        configPath,
        `export default { appendHistory: false, plugins: { awesome: { options: { charts: [], sections: ["default"] } } } };`,
      );
      await writeFile(
        runner,
        `
      import { writeFile } from "node:fs/promises";
      const rerun = process.env.ALLURE_RERUN !== undefined;
      const results = ${JSON.stringify(results)};
      if (!rerun) await writeFile(results + "/retry.mmd", "sequenceDiagram\\nClient->>Server: early attempt");
      await writeFile(results + "/" + (rerun ? "passed" : "failed") + "-result.json", JSON.stringify({
        uuid: rerun ? "passed" : "failed", historyId: "selective-rerun", name: "Selective rerun", fullName: "selective-rerun",
        status: rerun ? "passed" : "failed", stage: "finished", start: rerun ? 2000 : 1000, stop: rerun ? 2100 : 1100,
        attachments: rerun ? [] : [{ name: "Early diagram", source: "retry.mmd", type: "application/vnd.allure.diagrams.mermaid" }]
      }));
      process.exitCode = rerun ? 0 : 1;
    `,
      );
      const runResult = await runCommand(
        process.execPath,
        [
          cliPath,
          "run",
          "--config",
          configPath,
          "--output",
          output,
          "--results-dir",
          results,
          "--rerun",
          "1",
          "--",
          process.execPath,
          runner,
        ],
        { cwd: root },
      );
      await attachCommandOutput("selective rerun", runResult);
      const scripts = async () => (await readdir(output)).filter((file) => file.endsWith(".js"));
      expect((await scripts()).some((file) => file.startsWith("attachment-mermaid-"))).toBe(true);
      expect((await scripts()).some((file) => file.startsWith("chart-bar-"))).toBe(false);
      await rm(results, { recursive: true });
      await mkdir(results);
      const dumpResult = await runCommandWithExitCode(
        process.execPath,
        [
          cliPath,
          "run",
          "--config",
          configPath,
          "--output",
          join(root, "dump-report"),
          "--results-dir",
          results,
          "--dump",
          join(root, "snapshot"),
          "--",
          process.execPath,
          runner,
        ],
        { cwd: root, env: { ALLURE_RERUN: undefined } },
      );
      await attachCommandOutput("selective dump", dumpResult);
      expect(dumpResult.exitCode).toBe(1);
      expect(await pathExists(dump)).toBe(true);
      // The dump contains the failed attempt and its attachment; regeneration must discover that viewer.
      const restore = await runCommand(
        process.execPath,
        [cliPath, "generate", "--config", configPath, "--output", output, "--dump", dump],
        { cwd: root },
      );
      await attachCommandOutput("selective dump restore", restore);
      expect((await scripts()).some((file) => file.startsWith("attachment-mermaid-"))).toBe(true);
      await rm(results, { recursive: true });
      await mkdir(results);
      await writeJson(join(results, "passed-result.json"), {
        uuid: "final",
        name: "No attachments",
        fullName: "no-attachments",
        status: "passed",
      });
      await writeFile(join(output, "user.txt"), "user");
      for (const clean of [false, true]) {
        const generated = await runCommand(
          process.execPath,
          [cliPath, "generate", "--config", configPath, "--output", output, ...(clean ? ["--clean"] : []), results],
          { cwd: root },
        );
        await attachCommandOutput(`selective generate clean=${clean}`, generated);
        expect((await scripts()).some((file) => file.startsWith("attachment-mermaid-"))).toBe(!clean);
        if (!clean) expect(await readFile(join(output, "user.txt"), "utf8")).toBe("user");
        else expect(await pathExists(join(output, "user.txt"))).toBe(false);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30000);
});

const waitForOutput = (pattern: RegExp, streams: (NodeJS.ReadableStream | null)[], timeoutMs = 120_000) =>
  new Promise<string>((resolvePromise, rejectPromise) => {
    let output = "";

    const cleanup = () => {
      clearTimeout(timeout);

      for (const stream of streams) {
        stream?.off("data", onData);
        stream?.off("error", onError);
      }
    };

    const timeout = setTimeout(() => {
      cleanup();
      rejectPromise(new Error(`Timed out waiting for ${pattern}, got:\n${output || "<no output>"}`));
    }, timeoutMs);

    const onData = (chunk: Buffer | string) => {
      output += chunk.toString();

      if (pattern.test(output)) {
        cleanup();
        resolvePromise(output);
      }
    };

    const onError = (error: Error) => {
      cleanup();
      rejectPromise(error);
    };

    for (const stream of streams) {
      stream?.on("data", onData);
      stream?.on("error", onError);
    }
  });

// the report is written before the server starts, but the file may still be a few ticks away
const readHistoryEntries = async (historyPath: string, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const content = await readFile(historyPath, "utf-8");
      const entries = content
        .split("\n")
        .filter((line) => line.trim().length)
        .map((line) => JSON.parse(line) as { uuid: string; testResults: Record<string, unknown> });

      if (entries.length) {
        return entries;
      }
    } catch (err) {
      if (Date.now() > deadline) {
        throw err;
      }
    }

    if (Date.now() > deadline) {
      throw new Error(`${historyPath} hasn't been written`);
    }

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
};

const terminate = async (child: ReturnType<typeof spawn>) => {
  const closed = new Promise<void>((resolvePromise) => {
    child.once("close", () => resolvePromise());
  });

  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
    await Promise.race([closed, new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5_000).unref())]);
    return;
  }

  const exited = terminationOf(child);

  // `serve` may have spawned children of its own; leaving them behind would keep the CI job busy
  await stopProcessTree(child.pid);

  const killed = await Promise.race([
    exited.then(() => true),
    new Promise<false>((resolvePromise) => setTimeout(() => resolvePromise(false), 5_000).unref()),
  ]);

  if (!killed) {
    await stopProcessTree(child.pid, { signal: "SIGKILL" });
    await exited;
  }

  await Promise.race([closed, new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 5_000).unref())]);
};

/**
 * Regression test for https://github.com/allure-framework/allure3/issues/827: `allure serve` used to
 * generate the report and then exit without ever starting the server when `historyPath` was
 * configured.
 */
describe("serve command integration", () => {
  let workspace: string;

  beforeEach(async () => {
    await epic("coverage");
    await feature("cli-commands");
    await story("serve.integration");
    await label("coverage", "cli-commands");

    workspace = await mkdtemp(join(tmpdir(), "allure-serve-history-"));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it("keeps the HTTP server running when historyPath is configured", { timeout: 240_000 }, async () => {
    const historyPath = join(workspace, "allure-history.jsonl");

    await mkdir(join(workspace, "allure-results"), { recursive: true });
    await writeJson(join(workspace, "allure-results", "x-result.json"), {
      uuid: "11111111-1111-1111-1111-111111111111",
      historyId: "abc",
      name: "dummy test",
      status: "passed",
      stage: "finished",
      start: 1_784_900_000_000,
      stop: 1_784_900_001_000,
      labels: [],
      steps: [],
      parameters: [],
      links: [],
    });
    await writeFile(
      join(workspace, "allurerc.mjs"),
      `export default {
  name: "repro",
  historyPath: ${JSON.stringify(historyPath)},
};
`,
      "utf-8",
    );

    const child = spawn(process.execPath, [cliPath, "serve", "allure-results"], {
      cwd: workspace,
      env: childEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      const serverPattern = /Allure is running on http:\/\/localhost:\d+/;
      let earlyOutput = "";

      child.stdout?.on("data", (chunk: Buffer) => (earlyOutput += chunk.toString()));
      child.stderr?.on("data", (chunk: Buffer) => (earlyOutput += chunk.toString()));

      const exited = new Promise<never>((_, rejectPromise) => {
        child.once("exit", (code, signal) => {
          rejectPromise(
            new Error(
              `allure serve exited before starting the server (code: ${code}, signal: ${signal}):\n${earlyOutput || "<no output>"}`,
            ),
          );
        });
      });
      const output = await Promise.race([waitForOutput(serverPattern, [child.stdout, child.stderr]), exited]);

      await attachment("serve output", output, "text/plain");

      expect(output).toMatch(serverPattern);
      expect(child.exitCode).toBeNull();

      const history = await readHistoryEntries(historyPath);

      await attachment("history file", JSON.stringify(history, null, 2), "application/json");

      expect(history).toHaveLength(1);
    } finally {
      await terminate(child);
    }
  });
});
