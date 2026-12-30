import { readConfig } from "@allurereport/core";
import { serve } from "@allurereport/static-server";
import { epic, feature, label, story } from "allure-js-commons";
import { run } from "clipanion";
import { type Mock, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { generate } from "../../src/commands/commons/generate.js";
import { GenerateCommand } from "../../src/commands/generate.js";

vi.mock("@allurereport/core", async () => {
  return {
    readConfig: vi.fn(),
  };
});
vi.mock("@allurereport/static-server", async (importOriginal) => {
  return {
    ...(await importOriginal()),
    serve: vi.fn(),
  };
});
vi.mock("../../src/commands/commons/generate.js", () => ({
  generate: vi.fn(),
}));

beforeEach(async () => {
  await epic("coverage");
  await feature("cli-commands");
  await story("generate");
  await label("coverage", "cli-commands");
  vi.clearAllMocks();
});

describe("generate command", () => {
  it("should call generate with correct parameters when results directory is provided", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "allure-report", open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--cwd", "foo", "bar"]);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "foo",
        config: { output: "allure-report", open: false },
        resultsDir: ["bar"],
        dump: undefined,
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should call generate with empty array when resultsDir not provided", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate"]);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        resultsDir: [],
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should pass known issues override to readConfig", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--known-issues", "known.json", "baz"]);

    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      name: undefined,
      output: undefined,
      open: undefined,
      port: undefined,
      hideLabels: undefined,
      historyLimit: undefined,
      resolutions: { knownIssuesPath: "known.json" },
    });
  });

  it("should call generate with dump files when provided", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--dump", "dump.zip", "--dump", "dump.zip"]);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        dump: ["dump.zip", "dump.zip"],
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should call generate with both state dump files and results directory", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--dump", "dump.zip", "--dump", "dump.zip", "./allure-results"]);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: expect.any(String),
        config: { open: false },
        resultsDir: ["./allure-results"],
        dump: ["dump.zip", "dump.zip"],
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should prefer CLI arguments over config and defaults", async () => {
    (readConfig as Mock).mockResolvedValueOnce({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, [
      "generate",
      "--output",
      "foo",
      "--report-name",
      "bar",
      "--history-base-url",
      "https://bucket.example/runs/42",
      "baz",
    ]);

    expect(readConfig).toHaveBeenCalledTimes(1);
    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      name: "bar",
      output: "foo",
      open: undefined,
      port: undefined,
      hideLabels: undefined,
      historyLimit: undefined,
      historyBaseUrl: "https://bucket.example/runs/42",
      resolutions: { knownIssuesPath: undefined },
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: expect.any(String),
        config: { open: false },
        resultsDir: ["baz"],
        dump: undefined,
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should not overwrite readConfig values if no CLI arguments provided", async () => {
    (readConfig as Mock).mockResolvedValueOnce({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "foo"]);

    expect(readConfig).toHaveBeenCalledTimes(1);
    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      name: undefined,
      output: undefined,
      open: undefined,
      port: undefined,
      hideLabels: undefined,
      historyLimit: undefined,
      resolutions: { knownIssuesPath: undefined },
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: expect.any(String),
        config: { open: false },
        resultsDir: ["foo"],
        dump: undefined,
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should pass config to generate function", async () => {
    (readConfig as Mock).mockResolvedValueOnce({ output: "foo", open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--config", "bar.js", "baz"]);

    expect(readConfig).toHaveBeenCalledWith(expect.any(String), "bar.js", {
      name: undefined,
      output: undefined,
      open: undefined,
      port: undefined,
      hideLabels: undefined,
      historyLimit: undefined,
      resolutions: { knownIssuesPath: undefined },
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: expect.any(String),
        config: { output: "foo", open: false },
        resultsDir: ["baz"],
        dump: undefined,
      }),
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it("should propagate errors from generate function", async () => {
    const error = new Error("Generate failed");
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockRejectedValue(error);

    const code = await run(GenerateCommand, ["generate", "foo"]);

    expect(code).not.toBe(0);
    expect(serve).not.toHaveBeenCalled();
  });

  it("does not open a failed report", async () => {
    (readConfig as Mock).mockResolvedValue({ open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 1, generationFailed: true });

    expect(await run(GenerateCommand, ["generate", "--open", "foo"])).toBe(1);
    expect(serve).not.toHaveBeenCalled();
  });

  it("should return the quality gate exit code from generate", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue({ exitCode: 1 });

    const code = await run(GenerateCommand, ["generate", "foo"]);

    expect(code).toBe(1);
    expect(serve).not.toHaveBeenCalled();
  });

  it.each([0, 1])("does not open the previous report when writing a dump (exit code %i)", async (exitCode) => {
    (readConfig as Mock).mockResolvedValue({ output: "report", dump: "archive", open: true });
    (generate as Mock).mockResolvedValue({ exitCode });

    const code = await run(GenerateCommand, ["generate", "--open", "results"]);

    expect(serve).not.toHaveBeenCalled();
    expect(code).toBe(exitCode);
  });

  it.each([
    { exitCode: 0, expected: 0 },
    { exitCode: 1, expected: 2 },
  ])("should map only a failed gate to exit code 2 when opted in: $exitCode", async ({ exitCode, expected }) => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue({ exitCode });

    const code = await run(GenerateCommand, ["generate", "--distinct-quality-gate-exit-code", "foo"]);

    expect(code).toBe(expected);
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ resultsDir: ["foo"] }));
    expect(serve).not.toHaveBeenCalled();
  });

  it("should not remap reported generation failures when opted in", async () => {
    (readConfig as Mock).mockResolvedValue({ open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 1, generationFailed: true });

    expect(await run(GenerateCommand, ["generate", "--open", "--distinct-quality-gate-exit-code", "foo"])).toBe(1);
    expect(serve).not.toHaveBeenCalled();
  });

  it("should return 2 without serving when a failing gate dump is written", async () => {
    (readConfig as Mock).mockResolvedValue({ dump: "archive", open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 1 });

    expect(await run(GenerateCommand, ["generate", "--open", "--distinct-quality-gate-exit-code", "foo"])).toBe(2);
    expect(serve).not.toHaveBeenCalled();
  });

  it("should not remap report generation errors when opted in", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockRejectedValue(new Error("Generate failed"));

    const code = await run(GenerateCommand, ["generate", "--distinct-quality-gate-exit-code", "foo"]);

    expect(code).toBe(1);
    expect(serve).not.toHaveBeenCalled();
  });

  it("should not remap a serving error even when the quality gate failed", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "foo", open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 1, servePath: "foo" });
    (serve as Mock).mockRejectedValue(new Error("Serve failed"));

    const code = await run(GenerateCommand, ["generate", "--open", "--distinct-quality-gate-exit-code", "bar"]);

    expect(code).toBe(1);
    expect(serve).toHaveBeenCalled();
  });

  it("should serve the completed report before returning exit code 2", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "foo", open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 1, servePath: "foo" });
    (serve as Mock).mockResolvedValue(undefined);

    const code = await run(GenerateCommand, ["generate", "--open", "--distinct-quality-gate-exit-code", "bar"]);

    expect(code).toBe(2);
    expect(serve).toHaveBeenCalled();
  });

  it("should call serve when open flag is true", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "foo", open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 0, servePath: "foo" });
    (serve as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--open", "bar"]);

    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      name: undefined,
      output: undefined,
      open: true,
      port: undefined,
      hideLabels: undefined,
      historyLimit: undefined,
      resolutions: { knownIssuesPath: undefined },
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { output: "foo", open: true },
        resultsDir: ["bar"],
      }),
    );
    expect(serve).toHaveBeenCalledWith(
      expect.objectContaining({
        port: undefined,
        servePath: "foo",
        open: true,
      }),
    );
  });

  it("should start the server before returning a failed quality gate status", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "foo", open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 1, servePath: "foo" });
    (serve as Mock).mockResolvedValue(undefined);

    const code = await run(GenerateCommand, ["generate", "--open", "bar"]);

    expect(serve).toHaveBeenCalled();
    expect(code).toBe(1);
  });

  it("should pass host to serve when open flag is true and host is specified", async () => {
    (readConfig as Mock).mockResolvedValue({
      output: "foo",
      open: true,
      host: "127.0.0.1",
    });
    (generate as Mock).mockResolvedValue({ exitCode: 0, servePath: "foo" });
    (serve as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--open", "--host", "127.0.0.1", "bar"]);

    expect(readConfig).toHaveBeenCalledWith(
      expect.any(String),
      undefined,
      expect.objectContaining({ open: true, host: "127.0.0.1" }),
    );
    expect(serve).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "127.0.0.1",
        servePath: "foo",
        open: true,
      }),
    );
  });

  it("should pass port to serve when open flag is true and port is specified", async () => {
    (readConfig as Mock).mockResolvedValue({
      output: "foo",
      open: true,
      port: 10202,
    });
    (generate as Mock).mockResolvedValue({ exitCode: 0, servePath: "foo" });
    (serve as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--open", "--port", "10201", "bar"]);

    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      name: undefined,
      output: undefined,
      open: true,
      port: "10201",
      hideLabels: undefined,
      historyLimit: undefined,
      resolutions: { knownIssuesPath: undefined },
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        config: { output: "foo", open: true, port: 10202 },
        resultsDir: ["bar"],
      }),
    );
    expect(serve).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 10202,
        servePath: "foo",
        open: true,
      }),
    );
  });

  it("should not call serve when not open flag is passed", async () => {
    (readConfig as Mock).mockResolvedValue({ open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "foo"]);

    expect(generate).toHaveBeenCalled();
    expect(serve).not.toHaveBeenCalled();
  });

  it("should handle errors from serve function when open is true", async () => {
    const error = new Error("Serve failed");
    (readConfig as Mock).mockResolvedValue({ open: true });
    (generate as Mock).mockResolvedValue({ exitCode: 0, servePath: "foo" });
    (serve as Mock).mockRejectedValue(error);

    const code = await run(GenerateCommand, ["generate", "--open", "foo"]);

    expect(code).not.toBe(0);
    expect(generate).toHaveBeenCalled();
  });

  it("should pass hideLabels override to readConfig and use normalized config", async () => {
    (readConfig as Mock).mockResolvedValue({
      open: false,
      hideLabels: ["foo", "bar"],
    });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--hide-labels", "baz", "--hide-labels", "qux", "qut"]);

    expect(readConfig).toHaveBeenCalledWith(expect.any(String), undefined, {
      name: undefined,
      output: undefined,
      open: undefined,
      port: undefined,
      hideLabels: ["baz", "qux"],
      historyLimit: undefined,
      resolutions: { knownIssuesPath: undefined },
    });
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          hideLabels: ["foo", "bar"],
        }),
      }),
    );
  });

  it("should support multiple resultsDir", async () => {
    (readConfig as Mock).mockResolvedValue({});
    (generate as Mock).mockResolvedValue(undefined);
    (serve as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "foo", "bar"]);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        resultsDir: ["foo", "bar"],
      }),
    );
  });
});

describe("generate command --clean", () => {
  it("should pass clean flag to generate", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "allure-report", open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "--clean", "bar"]);

    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ clean: true }));
  });

  it("should not clean by default", async () => {
    (readConfig as Mock).mockResolvedValue({ output: "allure-report", open: false });
    (generate as Mock).mockResolvedValue(undefined);

    await run(GenerateCommand, ["generate", "bar"]);

    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ clean: undefined }));
  });
});
