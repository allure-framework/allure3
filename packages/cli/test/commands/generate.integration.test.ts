import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vite-plus/test";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../../cli.js", import.meta.url));
const directories: string[] = [];

const fixture = async (status: "passed" | "failed", withGate = true) => {
  const cwd = await mkdtemp(join(tmpdir(), "allure-generate-gate-"));
  directories.push(cwd);
  const results = join(cwd, "allure-results");
  const output = join(cwd, "report");
  await mkdir(results);
  await writeFile(
    join(results, "test-result.json"),
    JSON.stringify({
      uuid: "test",
      historyId: "test",
      name: "Example",
      fullName: "Example",
      status,
      start: 1,
      stop: 2,
    }),
  );
  const config = join(cwd, "allurerc.mjs");
  await writeFile(
    config,
    `export default { output: ${JSON.stringify(output)}, ${withGate ? "qualityGate: {rules: [{maxFailures: 0}]}" : ""} };`,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("ALLURE_")),
  );
  const run = async (flags: string[] = [], input = results) => {
    try {
      const { stdout, stderr } = await execute(
        process.execPath,
        [cli, "generate", "--cwd", cwd, "--config", config, ...flags, input],
        { env, timeout: 60_000 },
      );
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failure = error as Error & { code?: number; stdout?: string; stderr?: string };
      // A launch error or timeout is not a successful assertion of CLI exit behavior.
      if (typeof failure.code !== "number") {
        throw error;
      }
      return { code: failure.code, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
    }
  };
  return { cwd, output, results, run };
};

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("generate quality gate exit codes", { timeout: 90_000 }, () => {
  it.each([
    { status: "failed" as const, flags: [], expected: 1 },
    { status: "failed" as const, flags: ["--distinct-quality-gate-exit-code"], expected: 2 },
    { status: "passed" as const, flags: ["--distinct-quality-gate-exit-code"], expected: 0 },
  ])(
    "returns $expected for $status and flags $flags after writing gate results",
    async ({ status, flags, expected }) => {
      const { output, run } = await fixture(status);
      const result = await run(flags);

      expect(result.code).toBe(expected);
      const widget = JSON.parse(await readFile(join(output, "widgets", "quality-gate.json"), "utf8"));
      expect(Object.values(widget).flat()).toEqual(expect.arrayContaining([expect.objectContaining({ status })]));
      await expect(readFile(join(output, "index.html"), "utf8")).resolves.toContain("<html");
    },
  );

  it("returns zero when no gate is configured even if a test failed", async () => {
    const { run } = await fixture("failed", false);
    expect((await run(["--distinct-quality-gate-exit-code"])).code).toBe(0);
  });

  it("writes a failing gate dump before returning exit code 2 and restores it in a later report", async () => {
    const { cwd, output, run } = await fixture("failed");
    const dump = join(cwd, "failed-gate");
    const config = join(cwd, "allurerc.mjs");
    await writeFile(
      config,
      `export default { dump: ${JSON.stringify(dump)}, qualityGate: {rules: [{maxFailures: 0}]} };`,
    );
    expect((await run(["--distinct-quality-gate-exit-code"])).code).toBe(2);
    await expect(readFile(`${dump}.zip`)).resolves.toBeTruthy();

    // A later publish step uses the persisted gate results without re-evaluating them.
    await writeFile(config, `export default { output: ${JSON.stringify(output)} };`);
    const result = await run(
      ["--distinct-quality-gate-exit-code", "--dump", `${dump}.zip`],
      join(cwd, "missing-results"),
    );
    expect(result.code).toBe(0);
    const widget = JSON.parse(await readFile(join(output, "widgets", "quality-gate.json"), "utf8"));
    expect(Object.values(widget).flat()).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: "failed" })]),
    );
  });

  it("preserves missing input failure as exit code 1", async () => {
    const { cwd, run } = await fixture("failed");
    const result = await run(["--distinct-quality-gate-exit-code"], join(cwd, "missing-results"));
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("No test results directories found");
  });

  it("preserves invalid output failure as exit code 1 even with a failing gate", async () => {
    const { cwd, results, run } = await fixture("failed");
    const outputFile = join(cwd, "not-a-directory");
    await writeFile(outputFile, "existing file");
    const result = await run(["--distinct-quality-gate-exit-code", "--output", outputFile], results);
    expect(result.code).toBe(1);
    expect(await readFile(outputFile, "utf8")).toBe("existing file");
  });
});
