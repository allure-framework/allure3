import { type ExecFileException, type ExecFileOptionsWithStringEncoding, execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
export const cliPath = fileURLToPath(new URL("../../../cli.js", import.meta.url));
const maxBuffer = 10 * 1024 * 1024;

export type RunCommandOptions = ExecFileOptionsWithStringEncoding;

export const childEnvironment = (overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("ALLURE_"))),
  ...overrides,
});

export const runCommand = async (command: string, args: string[], options: RunCommandOptions = {}) => {
  const { env: customEnv, ...restOptions } = options;

  return await execFileAsync(command, args, {
    cwd: repoRoot,
    env: childEnvironment(customEnv),
    maxBuffer,
    ...restOptions,
    encoding: "utf8",
  });
};

export const runCommandWithExitCode = async (command: string, args: string[], options: RunCommandOptions = {}) => {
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

export const writeJson = async (filePath: string, value: unknown) => {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf-8");
};
