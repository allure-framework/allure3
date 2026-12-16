import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { step } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

describe("Notebook fixture timeline", () => {
  let directory: string | undefined;
  let notebook: string;

  // The short delays give each phase a visible width in the sandbox timeline.
  beforeEach(async () => {
    await step("Set up a temporary notebook", async () => {
      directory = await mkdtemp(join(tmpdir(), "allure-notebook-"));
      notebook = join(directory, "notes.txt");

      await writeFile(notebook, "First note\n");
      await delay(120);
    });
  });

  afterEach(async () => {
    await step("Tear down the temporary notebook", async () => {
      if (directory) {
        await rm(directory, { recursive: true, force: true });

        directory = undefined;
      }

      await delay(80);
    });
  });

  it("reads the first note @allure.label.host:notebook-demo", async () => {
    await step("Read the seeded notebook", async () => {
      await delay(150);

      expect(await readFile(notebook, "utf8")).toBe("First note\n");
    });
  });

  it("appends a second note @allure.label.host:notebook-demo", async () => {
    await step("Append a note and read both lines", async () => {
      await appendFile(notebook, "Second note\n");
      await delay(200);

      expect(await readFile(notebook, "utf8")).toBe("First note\nSecond note\n");
    });
  });
});
