import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  MAX_ENVIRONMENT_ID_LENGTH,
  MAX_ENVIRONMENT_NAME_LENGTH,
  matchCategory,
  normalizeCategoriesConfig,
  shouldHideLabel,
} from "@allurereport/core-api";
import type { Config, PluginConstructorContext } from "@allurereport/plugin-api";
import { epic, feature, label, story } from "allure-js-commons";
import type { MockInstance } from "vite-plus/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { FullConfig } from "../src/api.js";
import {
  findConfig,
  getPluginId,
  getPluginInstance,
  loadJsonConfig,
  loadTsConfig,
  loadYamlConfig,
  readConfig,
  readRawConfig,
  resolveConfig,
  resolvePlugin,
  validateConfig,
} from "../src/config.js";
import { importWrapper } from "../src/utils/module.js";
import { isWindows } from "../src/utils/windows.js";

class PluginFixture {}

vi.mock("../src/utils/module.js", () => ({
  resolveModulePath: (specifier: string) => specifier,
  isPackageEntry: () => false,
  importWrapper: vi.fn(),
}));
beforeEach(async () => {
  vi.clearAllMocks();
  await epic("coverage");
  await feature("report-config");
  await story("config");
  await label("coverage", "report-config");
  (importWrapper as unknown as MockInstance).mockResolvedValue({ default: PluginFixture });
});

describe("plugin descriptor expression warnings", () => {
  afterEach(() => vi.restoreAllMocks());

  it("inspects descriptors before their import without changing constructor context", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const enabled = "${{ env.ENABLED }}";

    const input = {
      plugins: {
        custom: { import: "${{ env.IMPORT }}", enabled: enabled as unknown as boolean },
      },
    };

    const config = await resolveConfig(input);
    await resolveConfig(input);

    expect(importWrapper).toHaveBeenCalledWith("@allurereport/plugin-${{ env.IMPORT }}");
    expect(warn.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(importWrapper).mock.invocationCallOrder[0]);
    expect(config.plugins?.find(({ id }) => id === "custom")?.enabled).toBe(enabled);
    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.plugins.custom.import; the value will not be evaluated."],
      ["Dynamic expressions are not supported at config.plugins.custom.enabled; the value will not be evaluated."],
    ]);
  });
});

describe("unsupported core expressions", () => {
  let resolveConfig: typeof import("../src/config.js").resolveConfig;

  beforeEach(async () => {
    vi.resetModules();
    ({ resolveConfig } = await import("../src/config.js"));
  });
  afterEach(() => vi.restoreAllMocks());

  it("does not read config getters discarded by overrides", async () => {
    const discarded = vi.fn((): never => {
      throw new Error("discarded config value was read");
    });
    const input: Config = {};
    for (const key of ["output", "name", "plugins"]) {
      Object.defineProperty(input, key, { enumerable: true, get: discarded });
    }

    const config = await resolveConfig(input, { output: "safe", name: "Safe", plugins: {} });

    expect(config.name).toBe("Safe");
    expect(config.output).toBe(resolve("safe"));
    expect(config.plugins).toEqual([]);
    expect(discarded).not.toHaveBeenCalled();
  });

  it("warns once without leaking values or changing output normalization", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const output = "${{ env.SECRET }}";

    const config = await resolveConfig({ output }, { plugins: {} });
    await resolveConfig({ output: "${{ env.OTHER }}" }, { plugins: {} });

    expect(config.output).toBe(resolve(output));
    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.output; the value will not be evaluated."],
    ]);
  });

  it("only inspects selected nullish override values", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const input = { output: "${{ env.IGNORED }}", historyBaseUrl: "${{ env.IGNORED }}" };

    await resolveConfig(input, { output: "safe", historyBaseUrl: "safe", plugins: {} });
    expect(warn).not.toHaveBeenCalled();
    await resolveConfig(input, { output: "${{ env.SELECTED }}", historyBaseUrl: undefined, plugins: {} });

    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.output; the value will not be evaluated."],
      ["Dynamic expressions are not supported at config.historyBaseUrl; the value will not be evaluated."],
    ]);
  });

  it("preserves evaluated names and hidden labels but treats name overrides as literals", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const input = { name: "${{ 'Report' }}" };

    const evaluated = await resolveConfig(input, { hideLabels: ["${{ name == 'owner' }}"], plugins: {} });
    await resolveConfig(input, { name: "Safe", plugins: {} });
    expect(warn).not.toHaveBeenCalled();
    const literal = await resolveConfig(input, { name: "${{ 'Override' }}", plugins: {} });

    expect(evaluated.name).toBe("Report");
    expect(shouldHideLabel("owner", evaluated.hideLabels)).toBe(true);
    expect(literal.name).toBe("${{ 'Override' }}");
    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.name (report-name override); the value will not be evaluated."],
    ]);
  });

  it("classifies disabled sections by capability, not execution", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await resolveConfig(
      {
        qualityGate: {
          enabled: false,
          use: [{ rule: "custom", message: "${{ env.MESSAGE }}" }],
          rules: [{ id: "${{ env.ID }}", custom: "${{ env.EXPECTED }}" }],
        },
      } as Config,
      { plugins: {} },
    );

    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.qualityGate.rules[0].id; the value will not be evaluated."],
    ]);
  });
});

describe("flaky detection configuration", () => {
  it.each([
    ["algorithm", "failure-rate"],
    ["retryFailureThreshold", -0.1],
    ["retryFailureThreshold", 1.1],
    ["retryFailureThreshold", Number.POSITIVE_INFINITY],
    ["retryFailureThreshold", "0.1"],
  ])("rejects invalid classifier setting %s=%s", async (field, value) => {
    const input = { flakyDetection: { [field]: value } } as Config;

    await expect(resolveConfig(input, { plugins: {} })).rejects.toThrow(`flakyDetection.${field}`);
  });
  it.each([0, 0.1, 1])("accepts retry failure rate with threshold %s", async (retryFailureThreshold) => {
    const input: Config = { flakyDetection: { algorithm: "retry-failure-rate", retryFailureThreshold } };

    const config = await resolveConfig(input, { plugins: {} });

    expect(config.flakyDetection).toEqual(input.flakyDetection);
  });
  it.each([1, 5])("preserves stabilizationPeriod=%s", async (stabilizationPeriod) => {
    const input = { flakyDetection: { stabilizationPeriod } };

    const config = await resolveConfig(input, { plugins: {} });

    expect(config.flakyDetection?.stabilizationPeriod).toBe(stabilizationPeriod);
  });
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects stabilizationPeriod=%s",
    async (stabilizationPeriod) => {
      const input = { flakyDetection: { stabilizationPeriod } };

      const resolution = resolveConfig(input, { plugins: {} });

      await expect(resolution).rejects.toThrow("flakyDetection.stabilizationPeriod");
    },
  );
  it.each([-2, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("rejects historyDepth=%s", async (historyDepth) => {
    const input = { flakyDetection: { historyDepth } };

    const resolution = resolveConfig(input, { plugins: {} });

    await expect(resolution).rejects.toThrow("flakyDetection.historyDepth");
  });
  it.each([
    { historyDepth: 5 },
    { historyDepth: 3, stabilizationPeriod: 3 },
    { historyDepth: 3, stabilizationPeriod: 4 },
  ])("rejects stabilization periods that cannot fit below bounded history $historyDepth", async (flakyDetection) => {
    const resolution = resolveConfig({ flakyDetection }, { plugins: {} });

    await expect(resolution).rejects.toThrow("flakyDetection.stabilizationPeriod");
  });
  it.each([
    { historyDepth: 6 },
    { historyDepth: 3, stabilizationPeriod: 2 },
    { historyDepth: 0, stabilizationPeriod: 100 },
    { historyDepth: -1, stabilizationPeriod: 100 },
    { stabilizationPeriod: 100 },
  ])("accepts compatible bounded, unlimited and disabled history $historyDepth", async (flakyDetection) => {
    const config = await resolveConfig({ flakyDetection }, { plugins: {} });

    expect(config.flakyDetection).toEqual(flakyDetection);
  });
  it("rejects a non-boolean includePassedTests", async () => {
    const input = { flakyDetection: { includePassedTests: "true" } } as unknown as Config;

    const resolution = resolveConfig(input, { plugins: {} });

    await expect(resolution).rejects.toThrow("flakyDetection.includePassedTests");
  });
});

describe("findConfig", () => {
  let fixturesDir: string;

  beforeEach(async () => {
    fixturesDir = await mkdtemp("config.test.ts-findConfig-");
  });

  afterEach(async () => {
    try {
      await rm(fixturesDir, { recursive: true });
    } catch {}
  });

  it("should find allurerc.js in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.js"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.js"));
  });

  it("should find allurerc.mjs in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.mjs"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.mjs"));
  });

  it("should find allurerc.cjs in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.cjs"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.cjs"));
  });

  it("should find allurerc.ts in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.ts"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.ts"));
  });

  it("should find allurerc.mts in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.mts"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.mts"));
  });

  it("should find allurerc.cts in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.cts"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.cts"));
  });

  it("should find allurerc.json in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.json"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.json"));
  });

  it("should find allurerc.yaml in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.yaml"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.yaml"));
  });

  it("should find allurerc.yml in cwd", async () => {
    await writeFile(join(fixturesDir, "allurerc.yml"), "some content", "utf-8");

    const found = await findConfig(fixturesDir);
    expect(found).toEqual(resolve(fixturesDir, "allurerc.yml"));
  });

  describe("default config files priority", () => {
    it("should attempt finding allurerc.js before allurerc.mjs", async () => {
      await writeFile(join(fixturesDir, "allurerc.js"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.mjs"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cjs"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.ts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.mts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.js"));
    });

    it("should attempt finding allurerc.mjs before allurerc.cjs", async () => {
      await writeFile(join(fixturesDir, "allurerc.mjs"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cjs"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.ts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.mts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.mjs"));
    });

    it("should attempt finding allurerc.cjs before allurerc.json", async () => {
      await writeFile(join(fixturesDir, "allurerc.cjs"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.ts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.mts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.cjs"));
    });

    it("should attempt finding allurerc.ts before allurerc.mts", async () => {
      await writeFile(join(fixturesDir, "allurerc.ts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.mts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.ts"));
    });

    it("should attempt finding allurerc.mts before allurerc.cts", async () => {
      await writeFile(join(fixturesDir, "allurerc.mts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.cts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.mts"));
    });

    it("should attempt finding allurerc.cts before allurerc.json", async () => {
      await writeFile(join(fixturesDir, "allurerc.cts"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.cts"));
    });

    it("should attempt finding allurerc.json before allurerc.yaml", async () => {
      await writeFile(join(fixturesDir, "allurerc.json"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.json"));
    });

    it("should attempt finding allurerc.yaml before allurerc.yml", async () => {
      await writeFile(join(fixturesDir, "allurerc.yaml"), "", "utf-8");
      await writeFile(join(fixturesDir, "allurerc.yml"), "", "utf-8");

      const found = await findConfig(fixturesDir);
      expect(found).toEqual(resolve(fixturesDir, "allurerc.yaml"));
    });
  });

  it("should find provided config path first", async () => {
    const fileName = "config.js";
    await writeFile(join(fixturesDir, fileName), "some content", "utf-8");

    const found = await findConfig(fixturesDir, fileName);
    expect(found).toEqual(resolve(fixturesDir, fileName));
  });

  it("should fail if provided config file is not found", async () => {
    const fileName = "config.js";

    await expect(findConfig(fixturesDir, fileName)).rejects.toThrow("invalid config path");
  });

  it("should accept absolute path to config", async () => {
    const fileName = "config.js";
    await writeFile(join(fixturesDir, fileName), "some content", "utf-8");

    const found = await findConfig(fixturesDir, resolve(fixturesDir, fileName));
    expect(found).toEqual(resolve(fixturesDir, fileName));
  });
});

describe("validateConfig", () => {
  it("should return a positive result if the config is valid", () => {
    expect(validateConfig({ name: "Allure" })).toEqual({
      valid: true,
      fields: [],
    });
  });

  it("should allow dynamicEnvironments", () => {
    expect(validateConfig({ dynamicEnvironments: () => "alpha" })).toEqual({
      valid: true,
      fields: [],
    });
  });

  it("should allow historyBaseUrl", () => {
    expect(validateConfig({ historyBaseUrl: "https://bucket.example/runs/42" })).toEqual({
      valid: true,
      fields: [],
    });
  });

  it("should allow resultsDir", () => {
    expect(validateConfig({ resultsDir: "./allure-results" })).toEqual({
      valid: true,
      fields: [],
    });
    expect(validateConfig({ resultsDir: ["./a", "./b"] })).toEqual({
      valid: true,
      fields: [],
    });
  });

  it("should allow dump", () => {
    expect(validateConfig({ dump: "./snapshots/stage_1" })).toEqual({
      valid: true,
      fields: [],
    });
  });

  it("should allow host", () => {
    expect(validateConfig({ host: "127.0.0.1" })).toEqual({
      valid: true,
      fields: [],
    });
  });

  it("should return array of unsupported fields if the config contains them", () => {
    // @ts-ignore
    expect(validateConfig({ name: "Allure", unknownField: "value" })).toEqual({
      valid: false,
      fields: ["unknownField"],
    });
  });
});

describe("getPluginId", () => {
  it("cuts off npm package scope and returns the rest part", () => {
    expect(getPluginId("@allurereport/classic")).toEqual("classic");
  });

  it("returns the same string if it doesn't have scope", () => {
    expect(getPluginId("classic")).toEqual("classic");
  });

  it("replaces slashes with dashes", () => {
    expect(getPluginId("allure/plugin/foo")).toEqual("allure-plugin-foo");
    expect(getPluginId("allure\\plugin\\foo")).toEqual("allure-plugin-foo");
  });

  it("trims whitespace around the key", () => {
    expect(getPluginId("  awesome  ")).toEqual("awesome");
  });

  it("rejects empty and whitespace-only keys", () => {
    expect(() => getPluginId("")).toThrow(/empty or whitespace-only/);
    expect(() => getPluginId("   ")).toThrow(/empty or whitespace-only/);
  });

  it("rejects . and .. and .. segments after normalization", () => {
    expect(() => getPluginId("..")).toThrow(/must not/);
    expect(() => getPluginId(".")).toThrow(/must not/);
    expect(() => getPluginId("foo..bar")).toThrow(/must not contain/);
    expect(() => getPluginId("seg/foo/../bar")).toThrow(/must not contain/);
  });

  it.skipIf(!isWindows())("rejects characters invalid on Windows file names", () => {
    expect(() => getPluginId("foo<bar")).toThrow(/Windows/);
    expect(() => getPluginId("foo:bar")).toThrow(/Windows/);
    expect(() => getPluginId("foo|bar")).toThrow(/Windows/);
  });

  it.skipIf(!isWindows())("rejects Windows reserved device names", () => {
    expect(() => getPluginId("CON")).toThrow(/reserved/);
    expect(() => getPluginId("com1")).toThrow(/reserved/);
    expect(() => getPluginId("LPT2")).toThrow(/reserved/);
  });

  it.skipIf(isWindows())("allows Windows-forbidden id characters and reserved-like names on non-Windows", () => {
    expect(getPluginId("foo:bar")).toEqual("foo:bar");
    expect(getPluginId("com1")).toEqual("com1");
    expect(getPluginId("foo<bar")).toEqual("foo<bar");
  });
});

const createModuleNotFoundError = (code: "ERR_MODULE_NOT_FOUND" | "MODULE_NOT_FOUND") => {
  const err = new Error(code === "MODULE_NOT_FOUND" ? "Cannot find module" : "Module not found");

  return Object.assign(err, { code });
};

describe("resolvePlugin", () => {
  const customPluginPath = "/tmp/custom-plugin/index.js";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    {
      title: "prepends @allurereport/plugin- prefix and falls back on ESM module-not-found",
      pluginPath: "classic",
      code: "ERR_MODULE_NOT_FOUND" as const,
    },
    {
      title: "falls back to the original path on CommonJS module-not-found",
      pluginPath: customPluginPath,
      code: "MODULE_NOT_FOUND" as const,
    },
  ])("$title", async ({ pluginPath, code }) => {
    const fixture = { name: "Allure" };
    const expectedPrefixedPath = `@allurereport/plugin-${pluginPath}`;

    (importWrapper as unknown as MockInstance).mockImplementation((path: string) => {
      if (path === expectedPrefixedPath) {
        throw createModuleNotFoundError(code);
      }

      return { default: fixture };
    });

    const plugin = await resolvePlugin(pluginPath);

    expect(importWrapper).toHaveBeenCalledTimes(2);
    expect(importWrapper).toHaveBeenNthCalledWith(1, expectedPrefixedPath);
    expect(importWrapper).toHaveBeenNthCalledWith(2, pluginPath);
    expect(plugin).toEqual(fixture);
  });

  it("throws an error when plugin can't be resolved", async () => {
    (importWrapper as unknown as MockInstance).mockRejectedValue(createModuleNotFoundError("ERR_MODULE_NOT_FOUND"));

    await expect(() => resolvePlugin("classic")).rejects.toThrow("Cannot resolve plugin: classic");
  });
});

describe("resolveConfig", () => {
  it("should set default name if it's not provided", async () => {
    const fixture = {} as Config;
    const resolved = await resolveConfig(fixture);

    expect(resolved.name).toEqual("Allure Report");
  });

  it("should return provided report name", async () => {
    const fixture = {
      name: "Allure",
    };
    const resolved = await resolveConfig(fixture);

    expect(resolved.name).toEqual(fixture.name);
  });

  it("should have no host by default", async () => {
    const resolved = await resolveConfig({});

    expect(resolved.host).toBeUndefined();
  });

  it("should return host from the config", async () => {
    const resolved = await resolveConfig({ host: "0.0.0.0" });

    expect(resolved.host).toBe("0.0.0.0");
  });

  it("should prefer host override over the config value", async () => {
    const resolved = await resolveConfig({ host: "0.0.0.0" }, { host: "127.0.0.1" });

    expect(resolved.host).toBe("127.0.0.1");
  });

  it("should return provided environment name", async () => {
    const fixture = {
      environment: "staging",
    };
    const resolved = await resolveConfig(fixture);

    expect(resolved.environment).toEqual("staging");
  });

  it("should normalize provided environment name", async () => {
    const resolved = await resolveConfig({
      environment: " staging ",
    });

    expect(resolved.environment).toEqual("staging");
  });

  it("should keep top-level hideLabels in resolved config", async () => {
    const resolved = await resolveConfig({
      hideLabels: ["owner", /^tag/],
    });

    expect(resolved.hideLabels).toEqual(["owner", /^tag/]);
  });

  it("compiles hidden-label expressions from the selected override", async () => {
    const input = { hideLabels: ["${{ name. }}"] };

    const resolved = await resolveConfig(input, {
      plugins: {},
      hideLabels: ["${{ name.startsWith('internal_') }}"],
    });

    expect(shouldHideLabel("internal_id", resolved.hideLabels)).toBe(true);
    expect(shouldHideLabel("public", resolved.hideLabels)).toBe(false);
  });

  it("allows an empty hidden-label override", async () => {
    const input = { hideLabels: ["${{ name. }}"] };

    const resolved = await resolveConfig(input, { plugins: {}, hideLabels: [] });

    expect(resolved.hideLabels).toEqual([]);
  });

  it("normalizes resultsDir string and array; omits empty values", async () => {
    expect((await resolveConfig({ resultsDir: "./a" })).resultsDir).toEqual(["./a"]);
    expect((await resolveConfig({ resultsDir: [" ./a ", "./b"] })).resultsDir).toEqual([" ./a ", "./b"]);
    expect((await resolveConfig({ resultsDir: "" })).resultsDir).toBeUndefined();
    expect((await resolveConfig({ resultsDir: [] })).resultsDir).toBeUndefined();
    expect((await resolveConfig({ resultsDir: ["  "] })).resultsDir).toEqual(["  "]);
  });

  it("should keep dump in resolved config", async () => {
    const resolved = await resolveConfig({ dump: "./snapshots/stage_1" });

    expect(resolved.dump).toBe("./snapshots/stage_1");
  });

  it("does not inject storage plugin and preserves allureService config", async () => {
    const resolved = await resolveConfig({
      allureService: {
        accessToken: "token",
        private: true,
        uploadConcurrency: 123,
        uploadMaxAttempts: 7,
        uploadMaxSimultaneousFailures: 2,
      },
      plugins: {
        awesome: { options: { publish: true } },
      },
    });

    expect(resolved.plugins?.some((x) => x.id === "storage")).toBe(false);
    expect(resolved.allureService).toEqual({
      accessToken: "token",
      private: true,
      uploadConcurrency: 123,
      uploadMaxAttempts: 7,
      uploadMaxSimultaneousFailures: 2,
    });
  });

  it("resolves allureService with optional upload settings", async () => {
    const resolved = await resolveConfig({
      allureService: {
        accessToken: "token",
      },
    });

    expect(resolved.allureService).toEqual({
      accessToken: "token",
      uploadMaxAttempts: undefined,
      uploadMaxSimultaneousFailures: undefined,
    });
  });

  it("normalizes invalid allureService upload options", async () => {
    const resolved = await resolveConfig({
      allureService: {
        accessToken: "token",
        uploadConcurrency: -1,
        uploadMaxAttempts: Number.POSITIVE_INFINITY,
        uploadMaxSimultaneousFailures: null as unknown as number,
      },
    });

    expect(resolved.allureService).toEqual({
      accessToken: "token",
      uploadMaxAttempts: undefined,
      uploadMaxSimultaneousFailures: undefined,
    });
  });

  it("floors fractional allureService upload options", async () => {
    const resolved = await resolveConfig({
      allureService: {
        accessToken: "token",
        uploadConcurrency: 10000.9,
        uploadMaxAttempts: 3.7,
        uploadMaxSimultaneousFailures: 2.9,
      },
    });

    expect(resolved.allureService).toEqual({
      accessToken: "token",
      uploadConcurrency: 10000,
      uploadMaxAttempts: 3,
      uploadMaxSimultaneousFailures: 2,
    });
  });

  it("does not inject storage plugin when no plugin is publishable", async () => {
    const resolved = await resolveConfig({
      allureService: { accessToken: "token" },
      plugins: {
        awesome: { options: {} },
      },
    });

    expect(resolved.plugins?.some((x) => x.id === "storage")).toBe(false);
  });

  it("does not inject storage when already configured", async () => {
    const resolved = await resolveConfig({
      allureService: { accessToken: "token" },
      plugins: {
        storage: { options: { publish: true } },
        awesome: { options: { publish: true } },
      },
    });

    expect(resolved.plugins?.filter((x) => x.id === "storage")).toHaveLength(1);
  });

  it("should allow to override top-level hideLabels", async () => {
    const resolved = await resolveConfig(
      {
        hideLabels: ["owner"],
      },
      {
        hideLabels: ["tag"],
      },
    );

    expect(resolved.hideLabels).toEqual(["tag"]);
  });

  it("should allow to override given report name", async () => {
    const fixture = {
      name: "Allure",
    };
    const resolved = await resolveConfig(fixture, { name: "Custom" });

    expect(resolved.name).toEqual("Custom");
  });

  it("shouldn't set default history path if it's not provided", async () => {
    const fixture = {} as Config;
    const resolved = await resolveConfig(fixture);

    expect(resolved.historyPath).toBeUndefined();
  });

  it("should return provided history path", async () => {
    const fixture = {
      historyPath: "./history.jsonl",
    };
    const resolved = await resolveConfig(fixture);

    expect(resolved.historyPath).toEqual(resolve("./history.jsonl"));
  });

  it("should allow to override given history path", async () => {
    const fixture = {
      historyPath: "./history.jsonl",
    };
    const resolved = await resolveConfig(fixture, { historyPath: "./custom/history.jsonl" });

    expect(resolved.historyPath).toEqual(resolve("./custom/history.jsonl"));
  });

  it("should return the configured history URL base", async () => {
    const resolved = await resolveConfig({ historyBaseUrl: "https://bucket.example/runs/42" });

    expect(resolved.historyBaseUrl).toBe("https://bucket.example/runs/42");
  });

  it("should allow the history URL base to be overridden", async () => {
    const resolved = await resolveConfig(
      { historyBaseUrl: "https://bucket.example/runs/config" },
      { historyBaseUrl: "https://bucket.example/runs/cli" },
    );

    expect(resolved.historyBaseUrl).toBe("https://bucket.example/runs/cli");
  });

  it("should not set default known issues path when no known issues policy is configured", async () => {
    const resolved = await resolveConfig({} as Config);

    expect(resolved.resolutions?.knownIssuesPath).toBeUndefined();
  });

  it("should derive default known issues path when known issues rules are configured", async () => {
    const resolved = await resolveConfig({
      resolutions: {
        links: { jira: { urlTemplate: "https://jira.example/%s" } },
        rules: [
          {
            resolution: "issue",
            issue: { id: "SHOP-1", type: "jira" },
            testCaseId: ["tc-1"],
          },
        ],
      },
    });

    expect(resolved.resolutions?.knownIssuesPath).toEqual(resolve("./known-issues.json"));
  });

  it("should derive default known issues path when resolutions are configured", async () => {
    const resolved = await resolveConfig({
      resolutions: {
        rules: [],
      },
    });

    expect(resolved.resolutions?.knownIssuesPath).toEqual(resolve("./known-issues.json"));
  });

  it("should ignore empty known path", async () => {
    const resolved = await resolveConfig({
      resolutions: { knownIssuesPath: "", rules: [] },
    });

    expect(resolved.resolutions?.knownIssuesPath).toBeUndefined();
  });

  it("should read known file from provided exact file path", async () => {
    const fixture = {
      resolutions: { knownIssuesPath: "./known.json", rules: [] },
    };
    const resolved = await resolveConfig(fixture);

    expect(resolved.resolutions?.knownIssuesPath).toEqual(resolve("./known.json"));
  });

  it("should allow to override given exact known path", async () => {
    const fixture = {
      resolutions: { knownIssuesPath: "./known.json", rules: [] },
    };
    const resolved = await resolveConfig(fixture, {
      resolutions: { knownIssuesPath: "./custom-known.json" },
    });

    expect(resolved.resolutions?.knownIssuesPath).toEqual(resolve("./custom-known.json"));
  });

  it("should leave paths undefined when override is empty", async () => {
    const resolved = await resolveConfig(
      {
        resolutions: { knownIssuesPath: "./known.json", rules: [] },
      },
      { resolutions: { knownIssuesPath: "" } },
    );

    expect(resolved.resolutions?.knownIssuesPath).toBeUndefined();
  });

  it("should allow to override given history limit", async () => {
    const fixture = {
      historyLimit: 10,
    };
    const resolved = await resolveConfig(fixture, { historyLimit: 5 });

    expect(resolved.historyLimit).toEqual(5);
  });

  it("should set awesome and agent as default plugins if no plugins are provided", async () => {
    (importWrapper as unknown as MockInstance).mockResolvedValue({ default: PluginFixture });

    expect((await resolveConfig({})).plugins).toContainEqual({
      id: "awesome",
      enabled: true,
      options: {},
      plugin: expect.any(PluginFixture),
    });
    expect((await resolveConfig({ plugins: {} })).plugins).toContainEqual({
      id: "awesome",
      enabled: true,
      options: {},
      plugin: expect.any(PluginFixture),
    });
    expect((await resolveConfig({})).plugins).toContainEqual({
      id: "agent",
      enabled: true,
      options: {},
      plugin: expect.any(PluginFixture),
    });
    expect((await resolveConfig({ plugins: {} })).plugins).toContainEqual({
      id: "agent",
      enabled: true,
      options: {},
      plugin: expect.any(PluginFixture),
    });
  });

  it("should allow plugins to be disabled by override", async () => {
    vi.clearAllMocks();

    const resolved = await resolveConfig(
      {
        plugins: {
          custom: {
            import: "custom-plugin",
            options: {},
          },
        },
      },
      { plugins: {} },
    );

    expect(resolved.plugins).toEqual([]);
    expect(importWrapper).not.toHaveBeenCalled();
  });

  it("should append agent after configured plugins when agent is not specified", async () => {
    const resolved = await resolveConfig({
      plugins: {
        awesome: {
          options: {
            reportName: "Custom",
          },
        },
      },
    });

    expect(resolved.plugins?.map(({ id }) => id)).toEqual(["awesome", "agent"]);
  });

  it("should not duplicate agent when explicitly configured", async () => {
    const resolved = await resolveConfig({
      plugins: {
        awesome: {
          options: {},
        },
        agent: {
          options: {
            outputDir: "./out/agent-markdown",
          },
        },
      },
    });

    expect(resolved.plugins?.filter(({ id }) => id === "agent")).toHaveLength(1);
  });

  it("should honor disabled agent config", async () => {
    const resolved = await resolveConfig({
      plugins: {
        awesome: {
          options: {},
        },
        agent: {
          enabled: false,
          options: {
            outputDir: "./out/agent-markdown",
          },
        },
      },
    });

    expect(resolved.plugins?.map(({ id }) => id)).toEqual(["awesome"]);
  });

  it("loads only the default report and agent when TestOps is disabled", async () => {
    await resolveConfig({ testops: { enabled: false } });

    expect(vi.mocked(importWrapper).mock.calls).toEqual([
      ["@allurereport/plugin-awesome"],
      ["@allurereport/plugin-agent"],
    ]);
  });

  it("skips disabled plugin imports without activating default replacements", async () => {
    const resolved = await resolveConfig({
      plugins: { awesome: { enabled: false }, agent: { enabled: false } },
      testops: { enabled: false },
    });

    expect(importWrapper).not.toHaveBeenCalled();
    expect(resolved.plugins).toEqual([]);
  });

  it("should pass explicit plugin enabled state to plugin constructor", async () => {
    const constructorMock = vi.fn();

    class PluginWithConstructorFixture {
      constructor(options?: Record<string, any>, context?: PluginConstructorContext) {
        constructorMock(options, context);
      }
    }

    (importWrapper as unknown as MockInstance).mockResolvedValue({ default: PluginWithConstructorFixture });

    await resolveConfig({
      plugins: {
        custom: {
          import: "custom-plugin",
          options: {
            foo: "bar",
          },
        },
        enabled: {
          enabled: true,
        },
        disabled: {
          enabled: false,
        },
      },
    });

    expect(constructorMock).toHaveBeenCalledWith({ foo: "bar" }, {});
    expect(constructorMock).toHaveBeenCalledWith(undefined, { enabled: true });
    expect(constructorMock).not.toHaveBeenCalledWith(undefined, { enabled: false });
  });

  it("should throw an error when config contains unsupported fields", async () => {
    const fixture = {
      name: "Allure",
      unsupportedField: "value",
    } as Config;

    await expect(resolveConfig(fixture)).rejects.toThrow(
      "The provided Allure config contains unsupported fields: unsupportedField",
    );
  });

  it("should reject top-level environmentName public config field", async () => {
    await expect(
      resolveConfig({ environmentName: "staging" } as Config & { environmentName?: string }),
    ).rejects.toThrow("The provided Allure config contains unsupported fields: environmentName");
  });

  it("should reject top-level environmentId public config field", async () => {
    await expect(resolveConfig({ environmentId: "qa_env" } as Config & { environmentId?: string })).rejects.toThrow(
      "The provided Allure config contains unsupported fields: environmentId",
    );
  });

  it("should throw an error for invalid forced environment name", async () => {
    await expect(resolveConfig({ environment: "" })).rejects.toThrow(
      "The provided Allure config contains invalid environments: environment name must not be empty",
    );
  });

  it("should throw an error for invalid forced environment control characters", async () => {
    await expect(resolveConfig({ environment: "foo\nbar" })).rejects.toThrow(
      "The provided Allure config contains invalid environments: environment name must not contain control characters",
    );
  });

  it("should throw an error for invalid environment id with control characters", async () => {
    await expect(
      resolveConfig({
        environments: {
          "foo\r\nbar": {
            matcher: () => true,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config.environments["foo\\r\\nbar"]: id must contain only latin letters, digits, underscores, and hyphens',
    );
  });

  it("should pass dynamicEnvironments through to the resolved config", async () => {
    const dynamicEnvironments = () => "alpha";
    const resolved = await resolveConfig({ dynamicEnvironments });

    expect(resolved.dynamicEnvironments).toBe(dynamicEnvironments);
  });

  it("should turn the declarative dynamicEnvironments form into a resolver", async () => {
    const resolved = await resolveConfig({ dynamicEnvironments: { label: "host", pattern: /^[\w-]+/ } });

    expect(resolved.dynamicEnvironments?.({ labels: [{ name: "host", value: "srv1.example.com" }] })).toBe("srv1");
  });

  it("should reject an invalid declarative dynamicEnvironments", async () => {
    await expect(resolveConfig({ dynamicEnvironments: { label: "" } })).rejects.toThrow(
      /invalid dynamicEnvironments: label must be a non-empty string/,
    );
  });

  it("should reject environment ids with unsupported characters", async () => {
    await expect(
      resolveConfig({
        environments: {
          "foo/bar": {
            matcher: () => true,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config.environments["foo/bar"]: id must contain only latin letters, digits, underscores, and hyphens',
    );
  });

  it("should normalize environment values and keys", async () => {
    const resolved = await resolveConfig({
      environment: "default",
      environments: {
        foo: {
          matcher: () => true,
        },
      },
    });

    expect(resolved.environment).toBe("default");
    expect(Object.keys(resolved.environments ?? {})).toEqual(["foo"]);
  });

  it("should accept environment ID in the public environment field", async () => {
    const resolved = await resolveConfig({
      environment: "qa_env",
      environments: {
        qa_env: {
          name: " QA Env ",
          matcher: () => true,
        },
      },
    });

    expect(resolved.environment).toBe("qa_env");
    expect(Object.keys(resolved.environments ?? {})).toEqual(["qa_env"]);
    expect(resolved.environments?.qa_env?.name).toBe("QA Env");
  });

  it("should resolve environment display name to environment ID in the public environment field", async () => {
    const resolved = await resolveConfig({
      environment: " QA Env ",
      environments: {
        qa_env: {
          name: "QA Env",
          matcher: () => true,
        },
      },
    });

    expect(resolved.environment).toBe("qa_env");
  });

  it("should keep configured environment ids in resolved environments config", async () => {
    const resolved = await resolveConfig({
      environments: {
        compat_env: {
          name: "Compat Env",
          matcher: () => true,
        },
      },
    });

    expect(Object.keys(resolved.environments ?? {})).toEqual(["compat_env"]);
  });

  it("should reject duplicate display names across explicit environment ids", async () => {
    await expect(
      resolveConfig({
        environments: {
          qa_one: {
            name: "QA",
            matcher: () => true,
          },
          qa_two: {
            name: " QA ",
            matcher: () => false,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config.environments: normalized environment name "QA" is produced by ids ["qa_one","qa_two"]',
    );
  });

  it("should trim surrounding spaces from configured environment ids", async () => {
    const resolved = await resolveConfig({
      environments: {
        " QA ": {
          matcher: () => true,
        },
      },
    });

    expect(Object.keys(resolved.environments ?? {})).toEqual(["QA"]);
    expect(resolved.environments?.QA?.name).toBe("QA");
  });

  it("should reject duplicate ids after trimming surrounding spaces", async () => {
    await expect(
      resolveConfig({
        environments: {
          "foo": {
            matcher: () => true,
          },
          " foo ": {
            matcher: () => false,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config.environments: normalized key "foo" is produced by original keys ["foo"," foo "]',
    );
  });

  it("should accept environment names with max allowed length", async () => {
    const validBoundaryName = "a".repeat(MAX_ENVIRONMENT_NAME_LENGTH);

    await expect(
      resolveConfig({
        environment: validBoundaryName,
        environments: {
          [validBoundaryName]: {
            matcher: () => true,
          },
        },
      }),
    ).resolves.toBeDefined();
  });

  it("should accept configured environment ids with max allowed length through environment", async () => {
    const validBoundaryId = "a".repeat(MAX_ENVIRONMENT_ID_LENGTH);

    await expect(
      resolveConfig({
        environment: validBoundaryId,
        environments: {
          [validBoundaryId]: {
            name: "QA",
            matcher: () => true,
          },
        },
      }),
    ).resolves.toBeDefined();
  });

  it("should reject environments outside allowedEnvironments in config.environment", async () => {
    await expect(
      resolveConfig({
        environment: "baz",
        allowedEnvironments: ["foo", "bar"],
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config: environment id "baz" is not listed in allowedEnvironments',
    );
  });

  it("should reject invalid allowed environment ids", async () => {
    await expect(
      resolveConfig({
        allowedEnvironments: ["foo", "bar baz"],
      }),
    ).rejects.toThrow(
      "The provided Allure config contains invalid environments: config.allowedEnvironments[1]: id must contain only latin letters, digits, underscores, and hyphens",
    );
  });

  it("should reject allowed environment ids with surrounding spaces instead of normalizing them", async () => {
    await expect(
      resolveConfig({
        allowedEnvironments: [" foo "],
      }),
    ).rejects.toThrow(
      "The provided Allure config contains invalid environments: config.allowedEnvironments[0]: id must not contain leading or trailing whitespace",
    );
  });

  it("should reject duplicate allowed environment ids", async () => {
    await expect(
      resolveConfig({
        allowedEnvironments: ["foo", "foo"],
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config.allowedEnvironments: duplicated environment id "foo"',
    );
  });

  it("should reject configured environments outside allowedEnvironments", async () => {
    await expect(
      resolveConfig({
        allowedEnvironments: ["foo"],
        environments: {
          foo: {
            matcher: () => true,
          },
          bar: {
            matcher: () => false,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config.environments: environment id "bar" is not listed in allowedEnvironments',
    );
  });

  it("should keep display-name-only allowed environment entries raw and unmatched", async () => {
    await expect(
      resolveConfig({
        environment: "QA",
        allowedEnvironments: ["QA"],
        environments: {
          qa_env: {
            name: "QA",
            matcher: () => true,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config: environment id "qa_env" is not listed in allowedEnvironments',
    );
  });

  it("should reject forced environments outside allowedEnvironments", async () => {
    await expect(
      resolveConfig({
        environment: "QA",
        allowedEnvironments: ["prod"],
        environments: {
          qa: {
            name: "QA",
            matcher: () => true,
          },
        },
      }),
    ).rejects.toThrow(
      'The provided Allure config contains invalid environments: config: environment id "qa" is not listed in allowedEnvironments',
    );
  });

  it("should not validate quality gate environment ids against allowedEnvironments", async () => {
    await expect(
      resolveConfig({
        allowedEnvironments: ["qa_env"],
        qualityGate: {
          rules: [{ allTestsContainEnv: "bar", environmentsTested: ["qa_env", "bar"] }],
        },
      }),
    ).resolves.toBeDefined();
  });

  it("should not require default to be listed in allowedEnvironments", async () => {
    await expect(
      resolveConfig({
        allowedEnvironments: ["foo"],
        environments: {
          foo: {
            matcher: () => true,
          },
        },
      }),
    ).resolves.toBeDefined();
  });
});

describe("getPluginInstance", () => {
  it("should return plugin instance for the given plugin", () => {
    const fixture = {
      id: "awesome",
      enabled: true,
      options: {
        groupBy: ["test"],
      },
      plugin: new PluginFixture(),
    };
    const config = {
      plugins: [fixture],
    } as unknown as FullConfig;

    const pluginInstance = getPluginInstance(config, ({ plugin }) => plugin instanceof PluginFixture);

    expect(pluginInstance).toEqual(fixture);
  });

  it("should return first matched plugin instance when there are more same plugins definition than one", () => {
    const fixture1 = {
      id: "awesome1",
      enabled: true,
      options: {
        groupBy: ["test"],
      },
      plugin: new PluginFixture(),
    };
    const fixture2 = {
      id: "awesome2",
      enabled: true,
      options: {
        groupBy: ["test2"],
      },
      plugin: new PluginFixture(),
    };
    const config = {
      plugins: [fixture1, fixture2],
    } as unknown as FullConfig;

    const pluginInstance = getPluginInstance(config, ({ plugin }) => plugin instanceof PluginFixture);

    expect(pluginInstance).toEqual(fixture1);
  });
});

describe("loadJsonConfig", () => {
  let fixturesDir: string;

  beforeEach(async () => {
    fixturesDir = await mkdtemp("config.test.ts-loadJsonConfig-");
  });

  afterEach(async () => {
    try {
      await rm(fixturesDir, { recursive: true });
    } catch {}
  });

  it("should load valid json config file", async () => {
    const configPath = join(fixturesDir, "config.json");
    const configData = {
      name: "Test Report",
      historyPath: "./history.jsonl",
    };

    await writeFile(configPath, JSON.stringify(configData), "utf-8");

    const config = await loadJsonConfig(configPath);

    expect(config).toEqual(configData);
  });

  it("should return default config when file doesn't exist", async () => {
    const configPath = join(fixturesDir, "nonexistent.json");
    const config = await loadJsonConfig(configPath);

    expect(config).toEqual({});
  });

  it("should throw error when json is invalid", async () => {
    const configPath = join(fixturesDir, "invalid.json");

    await writeFile(configPath, "{ invalid json }", "utf-8");

    await expect(loadJsonConfig(configPath)).rejects.toThrow();
  });

  it("should return default config when parsed json is null", async () => {
    const configPath = join(fixturesDir, "empty.json");

    await writeFile(configPath, "null", "utf-8");

    const config = await loadJsonConfig(configPath);

    expect(config).toEqual({});
  });
});

describe("loadYamlConfig", () => {
  let fixturesDir: string;

  beforeEach(async () => {
    fixturesDir = await mkdtemp("config.test.ts-loadYamlConfig-");
  });

  afterEach(async () => {
    try {
      await rm(fixturesDir, { recursive: true });
    } catch {}
  });

  it("should load valid yaml config file", async () => {
    const configPath = join(fixturesDir, "config.yaml");
    const yamlContent = `name: Test Report
historyPath: ./history.jsonl
resolutions:
  knownIssuesPath: ./known.json
  rules: []`;
    await writeFile(configPath, yamlContent, "utf-8");

    const config = await loadYamlConfig(configPath);

    expect(config).toEqual({
      name: "Test Report",
      historyPath: "./history.jsonl",
      resolutions: { knownIssuesPath: "./known.json", rules: [] },
    });
  });

  it("should return default config when file doesn't exist", async () => {
    const configPath = join(fixturesDir, "nonexistent.yaml");
    const config = await loadYamlConfig(configPath);

    expect(config).toEqual({});
  });

  it("should throw error when yaml is invalid", async () => {
    const configPath = join(fixturesDir, "invalid.yaml");

    await writeFile(configPath, "name: Test\n  invalid: yaml\n   structure", "utf-8");

    await expect(loadYamlConfig(configPath)).rejects.toThrow();
  });
});

describe("loadTsConfig", () => {
  let fixturesDir: string;

  beforeEach(async () => {
    fixturesDir = await mkdtemp("config.test.ts-loadTsConfig-");
  });

  afterEach(async () => {
    try {
      await rm(fixturesDir, { recursive: true });
    } catch {}
  });

  it("should load a TypeScript config file", async () => {
    const configPath = join(fixturesDir, "config.ts");
    const configContent = `
import { defineConfig } from "@allurereport/plugin-api";
import type { Config } from "@allurereport/plugin-api";

const config: Config = defineConfig({
  name: "Typed Report",
  historyPath: "./history.jsonl",
});

export default config;
`;

    await writeFile(configPath, configContent, "utf-8");

    const config = await loadTsConfig(configPath);

    expect(config).toEqual({
      name: "Typed Report",
      historyPath: "./history.jsonl",
    });
  });

  it("should throw when a TypeScript config file is invalid", async () => {
    const configPath = join(fixturesDir, "invalid.ts");

    await writeFile(configPath, "export default {", "utf-8");

    await expect(loadTsConfig(configPath)).rejects.toThrow();
  });
});

describe("readConfig", () => {
  let fixturesDir: string;

  beforeEach(async () => {
    fixturesDir = await mkdtemp("config.test.ts-readConfig-");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    try {
      await rm(fixturesDir, { recursive: true });
    } catch {}
  });

  const yamlConfig = `
hideLabels:
  - owner
  - "\${{ name.matches('^internal_[0-9]+$') }}"
categories:
  - name: Timeout
    matchers:
      - message: unrelated
      - "\${{ has(data.message) && data.message.matches('timeout') && data.labels.exists(l, l.name == 'owner' && l.value == 'alice') }}"
`;

  it("loads expressions from YAML through runtime matching", async () => {
    const filename = "allurerc.yaml";
    await writeFile(join(fixturesDir, filename), yamlConfig, "utf-8");

    const config = await readConfig(fixturesDir, filename, { plugins: {} });
    const categories = normalizeCategoriesConfig(config.categories);
    const hidden = ["owner", "OWNER", "internal_42", "internal_id", "public", "_private"].map((name) =>
      shouldHideLabel(name, config.hideLabels),
    );
    const matched = matchCategory(categories, {
      status: "failed",
      flaky: false,
      labels: [{ name: "owner", value: "alice" }],
      message: "request failed: timeout",
    });

    expect(hidden).toEqual([true, false, true, false, false, true]);
    expect(matched?.name).toBe("Timeout");
  });

  it("loads JSON expressions with regex escaping and object-form categories", async () => {
    const content = JSON.stringify({
      hideLabels: ["${{ name.matches('^internal_\\\\d+$') }}"],
      categories: { rules: [{ name: "Slow", matchers: "${{ data.duration > 42 }}" }] },
    });
    await writeFile(join(fixturesDir, "allurerc.json"), content, "utf-8");

    const config = await readConfig(fixturesDir, undefined, { plugins: {} });
    const hidden = ["internal_42", "internal_id"].map((name) => shouldHideLabel(name, config.hideLabels));
    const matched = matchCategory(normalizeCategoriesConfig(config.categories), {
      status: "passed",
      flaky: false,
      labels: [],
      duration: 100,
    });

    expect(hidden).toEqual([true, false]);
    expect(matched?.name).toBe("Slow");
  });

  it.each([
    [
      `hideLabels:
  - owner
  - "\${{ name. }}"
`,
      "hideLabels[1]",
    ],
    [
      `categories:
  - name: Malformed
    matchers: "\${{ data. }}"
`,
      "categories[0].matchers",
    ],
  ])("rejects malformed YAML expressions with their configuration path: %s", async (content, path) => {
    await writeFile(join(fixturesDir, "allurerc.yaml"), content, "utf-8");

    const resolution = readConfig(fixturesDir, undefined, { plugins: {} });

    await expect(resolution).rejects.toThrow(`Invalid expression at ${path}:`);
  });

  it("should preserve the requested working directory", async () => {
    const config = await readConfig(fixturesDir);

    expect(config.cwd).toBe(resolve(fixturesDir));
  });

  it("should read a .js config", async () => {
    const configName = "config.js";
    const configContent = "export default { name: 'Foo' };";
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .mjs config", async () => {
    const configName = "config.mjs";
    const configContent = "export default { name: 'Foo' };";
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .cjs config", async () => {
    const configName = "config.cjs";
    const configContent = "module.exports = { name: 'Foo' };";
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .ts config", async () => {
    const configName = "config.ts";
    const configContent = `
import { defineConfig } from "@allurereport/plugin-api";
import type { Config } from "@allurereport/plugin-api";

const config: Config = defineConfig({ name: "Foo" });

export default config;
`;
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .mts config", async () => {
    const configName = "config.mts";
    const configContent = "export default { name: 'Foo' };";
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .cts config", async () => {
    const configName = "config.cts";
    const configContent = "module.exports = { name: 'Foo' };";
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .json config", async () => {
    const configName = "config.json";
    const configContent = '{ "name": "Foo" }';
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .yaml config", async () => {
    const configName = "config.yaml";
    const configContent = 'name: "Foo"';
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read a .yml config", async () => {
    const configName = "config.yml";
    const configContent = 'name: "Foo"';
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should discover and read allurerc.ts", async () => {
    const configContent = "export default { name: 'Foo' };";
    await writeFile(join(fixturesDir, "allurerc.ts"), configContent, "utf-8");

    const config = await readConfig(fixturesDir);

    expect(config).toEqual(expect.objectContaining({ name: "Foo" }));
  });

  it("should read top-level hideLabels from js config", async () => {
    const configName = "config.mjs";
    const configContent = 'export default { hideLabels: ["owner"] };';
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readConfig(fixturesDir, configName);

    expect(config).toEqual(expect.objectContaining({ hideLabels: ["owner"] }));
  });
});

describe("readRawConfig", () => {
  let fixturesDir: string;

  beforeEach(async () => {
    fixturesDir = await mkdtemp("config.test.ts-readRawConfig-");
  });

  afterEach(async () => {
    try {
      await rm(fixturesDir, { recursive: true });
    } catch {}
  });

  it("should read a raw .ts config", async () => {
    const configName = "config.ts";
    const configContent = `
import { defineConfig } from "@allurereport/plugin-api";
import type { Config } from "@allurereport/plugin-api";

const config: Config = defineConfig({
  name: "Foo",
  plugins: {
    awesome: {
      options: {
        reportName: "Typed Awesome",
      },
    },
  },
});

export default config;
`;
    await writeFile(join(fixturesDir, configName), configContent, "utf-8");

    const config = await readRawConfig(fixturesDir, configName);

    expect(config).toEqual(
      expect.objectContaining({
        name: "Foo",
        plugins: expect.objectContaining({
          awesome: expect.objectContaining({
            options: {
              reportName: "Typed Awesome",
            },
          }),
        }),
      }),
    );
  });
});
