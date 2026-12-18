import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import JiraPlugin from "@allurereport/plugin-jira";
import { run } from "clipanion";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { JiraClearCommand } from "../../src/commands/jira/clear.js";

describe("jira clear", () => {
  const options = { token: "config-token", webhook: "https://example.invalid/jira" };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      scenario: "disabled Jira",
      config: { plugins: { jira: { enabled: false, options } } },
      args: [],
      expected: options,
    },
    {
      scenario: "an aliased Jira plugin with dump output and a CLI token",
      config: { dump: "shard", plugins: { tracker: { import: "@allurereport/plugin-jira", options } } },
      args: ["--token", "cli-token"],
      expected: { ...options, token: "cli-token" },
    },
  ])("reads credentials for $scenario", async ({ config, args, expected }) => {
    const cwd = await mkdtemp(join(tmpdir(), "allure-jira-clear-"));
    const clear = vi.spyOn(JiraPlugin.prototype, "clearReports").mockResolvedValue(undefined);
    try {
      await writeFile(join(cwd, "config.json"), JSON.stringify(config));

      await run(JiraClearCommand, [
        "jira",
        "clear",
        "--cwd",
        cwd,
        "--config",
        "config.json",
        "--issue",
        "JIRA-1",
        "--reports",
        ...args,
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }

    expect(clear).toHaveBeenCalledWith(["JIRA-1"]);
    expect(clear.mock.contexts[0]).toMatchObject({ options: expected });
  });
});
