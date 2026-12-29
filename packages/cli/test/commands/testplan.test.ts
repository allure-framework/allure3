import { execFile } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it, onTestFinished } from "vite-plus/test";

const execute = promisify(execFile);
const cli = join(import.meta.dirname, "../../cli.js");
const runTestPlan = (cwd: string, ...args: string[]) => {
  const env = { ...process.env };
  delete env.ALLURE_CLI_ACTIVE_COMMAND;
  return execute(process.execPath, [cli, "testplan", "./allure-results", ...args], { cwd, env, timeout: 15000 });
};

const readPlan = async (file: string) => JSON.parse(await readFile(file, "utf8"));

describe("testplan command", { timeout: 20000 }, () => {
  let cwd: string;

  beforeEach(async () => {
    await epic("coverage");
    await feature("cli-commands");
    await story("testplan");
    await label("coverage", "cli-commands");

    cwd = await mkdtemp(join(tmpdir(), "allure-testplan-"));
    onTestFinished(() => rm(cwd, { recursive: true, force: true }));
    const results = join(cwd, "allure-results");
    await mkdir(results);
    await writeFile(
      join(results, "failed-result.json"),
      JSON.stringify({
        uuid: "failed",
        name: "failed",
        fullName: "suite.failed",
        status: "failed",
        labels: [{ name: "ALLURE_ID", value: "42" }],
      }),
    );
  });

  it("replaces the default plan next to the results without overwriting other files", async () => {
    const plan = join(cwd, "testplan.json");
    const registry = join(cwd, "test-results.json");
    await writeFile(plan, JSON.stringify({ version: "1.0", tests: [{ selector: "suite.old" }] }));
    await writeFile(registry, "keep this registry");

    await runTestPlan(cwd);

    expect(await readPlan(plan)).toEqual({
      version: "1.0",
      tests: [{ id: "42", selector: "suite.failed" }],
      excludedTests: [],
    });
    expect(await readFile(registry, "utf8")).toBe("keep this registry");
    expect(await readdir(cwd)).not.toContain("plugin-testplan");
  });

  it("writes a muted-only plan at the requested path alongside existing directories", async () => {
    await writeFile(
      join(cwd, "allure-results", "muted-result.json"),
      JSON.stringify({
        uuid: "muted",
        name: "muted",
        fullName: "suite.muted",
        status: "passed",
        statusDetails: { muted: true },
      }),
    );
    const output = join(cwd, "out");
    await mkdir(join(output, "assets"), { recursive: true });

    await runTestPlan(cwd, "--muted-only", "--output", "out/custom.json");

    expect(await readPlan(join(output, "custom.json"))).toEqual({
      version: "1.0",
      tests: [],
      excludedTests: [{ selector: "suite.muted" }],
    });
    expect((await readdir(output)).sort()).toEqual(["assets", "custom.json"]);
  });

  it("creates missing parent directories for an absolute output path", async () => {
    const plan = join(cwd, "new", "dir", "test-results.json");

    await runTestPlan(cwd, "-o", plan);

    expect((await readPlan(plan)).tests).toEqual([{ id: "42", selector: "suite.failed" }]);
  });

  it("replaces the plan without modifying a hard-linked backup", async () => {
    const plan = join(cwd, "plan.json");
    const backup = join(cwd, "backup.json");
    await writeFile(plan, "previous plan");
    await link(plan, backup);

    await runTestPlan(cwd, "--output", "plan.json");

    expect((await readPlan(plan)).tests).toEqual([{ id: "42", selector: "suite.failed" }]);
    expect(await readFile(backup, "utf8")).toBe("previous plan");
  });

  it.skipIf(process.platform === "win32")("follows a directory symlink before resolving ..", async () => {
    await mkdir(join(cwd, "actual", "deep"), { recursive: true });
    await symlink("actual/deep", join(cwd, "link"));
    await writeFile(join(cwd, "plan.json"), "keep");

    await runTestPlan(cwd, "--output", "link/../plan.json");

    expect(await readFile(join(cwd, "plan.json"), "utf8")).toBe("keep");
    expect((await readPlan(join(cwd, "actual", "plan.json"))).tests).toEqual([{ id: "42", selector: "suite.failed" }]);
  });

  it("fails when a directory occupies the destination", async () => {
    const plan = join(cwd, "testplan.json");
    await mkdir(plan);
    await writeFile(join(plan, "keep"), "untouched");

    await expect(runTestPlan(cwd)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("testplan.json"),
      stdout: expect.not.stringContaining("test plan written"),
    });
    expect(await readFile(join(plan, "keep"), "utf8")).toBe("untouched");
    expect((await readdir(cwd)).sort()).toEqual(["allure-results", "testplan.json"]);
  });

  it("skips writing a plan when no tests match", async () => {
    const { stdout } = await runTestPlan(cwd, "--muted-only");

    expect(stdout).toContain("no muted tests found");
    expect(await readdir(cwd)).toEqual(["allure-results"]);
  });
});
