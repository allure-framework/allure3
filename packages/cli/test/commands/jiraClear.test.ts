import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import JiraPlugin from "@allurereport/plugin-jira";
import { Cli } from "clipanion";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import { JiraClearCommand } from "../../src/commands/jira/clear.js";

it("uses configured Jira credentials even when the project writes dumps", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jira-clear-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, "allurerc.json");
  const options = { token: "token", webhook: "https://example.com/webhook" };
  await writeFile(config, JSON.stringify({ dump: "shard", plugins: { jira: { options } } }));
  const clear = vi.spyOn(JiraPlugin.prototype, "clearResults").mockResolvedValue(undefined);
  onTestFinished(() => clear.mockRestore());

  await Cli.from([JiraClearCommand])
    .process(["jira", "clear", "--config", config, "--issue", "ABC-123", "--results"])
    .execute();

  expect(clear).toHaveBeenCalledWith(["ABC-123"]);
  expect(clear.mock.contexts[0]).toMatchObject({ options });
});
