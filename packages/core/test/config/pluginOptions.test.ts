import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import type { TestResult } from "@allurereport/core-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { getPluginId, resolveConfig } from "../../src/config.js";

const resolvePlugin = async (id: string, options: Record<string, unknown>, path?: string) => {
  const config = await resolveConfig({ plugins: { [id]: { import: path, options } } });
  return config.plugins!.find((plugin) => plugin.id === getPluginId(id))!;
};
const test = (name: string, status = "passed") => ({ name, status, labels: [] }) as unknown as TestResult;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it.each([
  { testops: { shareLaunchPerPipeline: true } },
  { plugins: { testops: { options: { shareLaunchPerPipeline: true } } } },
])("applies the caller's upload policy only to TestOps", async (input) => {
  const testOpsUpload = vi.fn(() => false);

  const config = await resolveConfig(input, { testOpsUpload });

  expect(testOpsUpload).toHaveBeenCalledExactlyOnceWith({ shareLaunchPerPipeline: true });
  expect(config.plugins?.find(({ id }) => id === "testops")?.plugin).toMatchObject({
    constructorContext: { upload: false },
  });
});

describe("dump plugin selection", () => {
  it("runs configured TestOps by default and skips unsupported plugin options", async () => {
    const config = await resolveConfig(
      {
        plugins: {
          log: {
            get options(): never {
              throw new Error("unexpected log options access");
            },
          },
        },
        testops: {},
      },
      { dump: "shard" },
    );

    expect(config.dump).toBe("shard");
    expect(config.plugins).toMatchObject([{ id: "testops", enabled: true }]);
  });

  it("recognizes dump support through the plugin constructor regardless of the configured ID", async () => {
    const config = await resolveConfig({
      dump: "shard",
      plugins: { uploader: { import: "@allurereport/core/testops" } },
    });

    expect(config.plugins).toMatchObject([{ id: "uploader", enabled: true }]);
  });

  it("skips disabled TestOps without reading credentials when dumping", async () => {
    const config = await resolveConfig({
      dump: "shard",
      testops: {
        enabled: false,
        get accessToken(): never {
          throw new Error("unexpected TestOps credentials access");
        },
      },
    });

    expect(config.plugins).toEqual([]);
  });
});

describe("TestOps configuration", () => {
  it("preserves custom TestOps plugin IDs and legacy descriptor options", async () => {
    const { default: TestOpsPlugin } = await import("@allurereport/core/testops");

    const config = await resolveConfig({
      plugins: {
        "testops": { enabled: false, options: { launchName: "Primary" } },
        "@allurereport/plugin-testops": {
          enabled: false,
          options: { launchName: "Secondary", shareLaunchPerPipeline: true },
        },
        "custom-testops": {
          import: "@allurereport/plugin-testops",
          enabled: false,
          options: { launchName: "${{ 'Custom launch' }}" },
        },
      },
    });

    const instances = config.plugins?.flatMap(({ id, enabled, options, plugin }) =>
      plugin instanceof TestOpsPlugin ? [{ id, enabled, launchName: options.launchName }] : [],
    );
    expect(instances).toEqual([
      { id: "testops", enabled: false, launchName: "Primary" },
      { id: "plugin-testops", enabled: false, launchName: "Secondary" },
      { id: "custom-testops", enabled: false, launchName: "Custom launch" },
    ]);
    const options = config.plugins?.find(({ id }) => id === "plugin-testops")?.options;
    expect(options).toMatchObject({ shareLaunchPerPipeline: true });
  });

  it("uses an explicit custom import even when the descriptor is named testops", async () => {
    const customPath = fileURLToPath(new URL("../fixtures/expression-plugin.mjs", import.meta.url));
    const plugin = await resolvePlugin("testops", { sections: [{ title: "${{ 'Custom' }}" }] }, customPath);

    expect(plugin.id).toBe("testops");
    expect(plugin.options.sections[0].title).toBe("Custom");
  });

  it("preserves inherited plugins when a JavaScript config explicitly selects the agent", async () => {
    const plugins = Object.create({ upload: { import: "testops", enabled: false } });
    plugins.agent = {};
    const config = await resolveConfig({ plugins });
    expect(config.plugins?.map(({ id }) => id)).toEqual(["agent", "upload"]);
  });

  it("does not activate inherited plugins when the agent is added by default", async () => {
    const plugins = Object.create({ upload: { import: "testops" } });
    const config = await resolveConfig({ plugins });
    expect(config.plugins?.map(({ id }) => id)).toEqual(["awesome", "agent"]);
  });

  it("disabling the top-level integration suppresses every legacy alias and keeps the default report", async () => {
    const ignored = { enabled: true, options: { filter: "${{ invalid. }}" } };
    const config = await resolveConfig({
      testops: { enabled: false },
      plugins: {
        testops: {
          get enabled(): never {
            throw new Error("unexpected legacy activation check");
          },
        },
        second: { ...ignored, import: "@allurereport/plugin-testops" },
        third: { ...ignored, import: "@allurereport/core/testops" },
        absolute: { ...ignored, import: createRequire(import.meta.url).resolve("@allurereport/plugin-testops") },
      },
    });
    expect(config.plugins?.map(({ id }) => id)).toEqual(["awesome", "agent"]);
  });

  it("preserves inherited and non-enumerable JavaScript options alongside CEL expressions", async () => {
    const filter = (result: TestResult) => result.status === "failed";
    class UploadOptions {
      launchName = "${{ 'Nightly' }}";
      get shareLaunchPerPipeline() {
        return true;
      }
      get filter() {
        return filter;
      }
    }
    const testops = Object.defineProperty(new UploadOptions(), "launchId", { value: 42 });
    const config = await resolveConfig({ testops });
    const options = config.plugins?.find(({ id }) => id === "testops")?.options;
    expect(options).toMatchObject({ launchName: "Nightly", launchId: 42, filter, shareLaunchPerPipeline: true });
  });

  it("preserves custom plugins whose normalized IDs collide with the built-in adapter", async () => {
    const config = await resolveConfig({
      testops: { enabled: true, projectId: "1", accessToken: "fixture", endpoint: "https://example.invalid" },
      plugins: { "@example/testops": { import: "csv" }, "testops-2": { import: "log" } },
    });
    expect(config.plugins?.map(({ id }) => id)).toEqual(["testops", "testops-2", "testops-3", "agent"]);
    expect(config.plugins?.[2]).toMatchObject({ enabled: true, options: { projectId: "1" } });
  });

  it("leaves project TestOps settings unread when a command overrides plugins", async () => {
    const config = {
      get testops(): never {
        throw new Error("unexpected TestOps config access");
      },
      plugins: { testops: {} },
    };
    expect((await resolveConfig(config, { plugins: {} })).plugins).toEqual([]);
    expect((await resolveConfig(config, { plugins: { agent: {} } })).plugins?.map(({ id }) => id)).toEqual(["agent"]);
  });

  it("reports native expression errors and warnings at the top-level config path", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      resolveConfig({
        testops: { accessToken: "${{ env.SECRET }}", launchName: "${{ 'Nightly' }}", filter: "${{ test. }}" },
      }),
    ).rejects.toThrow("testops.filter");
    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.testops.accessToken; the value will not be evaluated."],
    ]);
  });

  describe("with credentials from the environment", () => {
    beforeEach(() => {
      vi.stubEnv("CI", "true");
      vi.stubEnv("ALLURE_TOKEN", "test-token");
      vi.stubEnv("ALLURE_ENDPOINT", "https://example.com");
      vi.stubEnv("ALLURE_PROJECT_ID", "1");
    });

    it.each(["testops", "@allurereport/plugin-testops", "@allurereport/core/testops"])(
      "accepts omitted options for %s",
      async (pluginImport) => {
        const config = await resolveConfig({ plugins: { upload: { import: pluginImport, enabled: true } } });
        const instance = config.plugins?.find(({ id }) => id === "upload");

        expect(instance).toMatchObject({ enabled: true, plugin: { options: {} } });
      },
    );

    it.each([
      ["inherited", Object.create({ enabled: false })],
      ["non-enumerable", Object.defineProperty({}, "enabled", { value: false })],
    ] as const)("honors the %s disable flag in CI", async (_, descriptor) => {
      const config = await resolveConfig({ plugins: { testops: descriptor } });
      const instance = config.plugins?.find(({ id }) => id === "testops");

      expect(instance).toMatchObject({ enabled: false });
    });
  });
});

describe("plugin expression warnings", () => {
  it("uses constructor metadata for nested fields and never scans evaluated results", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const path = fileURLToPath(new URL("../fixtures/expression-plugin.mjs", import.meta.url));

    const plugin = await resolvePlugin(
      "custom-plugin",
      {
        sections: [{ title: "${{ '${{ literal }}' }}", unknown: "${{ env.SECRET }}" }],
      },
      path,
    );

    expect(plugin.options.sections[0].title).toBe("${{ literal }}");
    expect(warn.mock.calls).toEqual([
      [
        'Dynamic expressions are not supported at config.plugins["custom-plugin"].options.sections[0].unknown; the value will not be evaluated.',
      ],
    ]);
  });

  it("warns for options when the selected constructor has no metadata", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const plugin = await resolvePlugin("csv", { filter: "${{ literal }}" }, "@allurereport/plugin-progress");
    await resolvePlugin("csv", { filter: "${{ another }}" }, "@allurereport/plugin-progress");

    expect(plugin.options.filter).toBe("${{ literal }}");
    expect(warn.mock.calls).toEqual([
      ["Dynamic expressions are not supported at config.plugins.csv.options.filter; the value will not be evaluated."],
    ]);
  });

  it("ignores discarded maps and inspects disabled selected plugins exactly once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const input = { plugins: { discarded: { import: "not-a-plugin", options: { title: "${{ ignored }}" } } } };

    const empty = await resolveConfig(input, { plugins: {} });
    expect(empty.plugins).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    await resolveConfig(input, {
      plugins: {
        selected: { import: "@allurereport/plugin-progress", enabled: false, options: { title: "${{ literal }}" } },
      },
    });

    expect(warn.mock.calls).toEqual([
      [
        "Dynamic expressions are not supported at config.plugins.selected.options.title; the value will not be evaluated.",
      ],
    ]);
  });
});

describe("plugin option expressions", () => {
  it.each(["awesome", "classic", "dashboard", "csv", "log", "testops"])("normalizes %s test filters", async (kind) => {
    const plugin = await resolvePlugin(
      `${kind}-failed`,
      { filter: "${{ test.status == 'failed' }}" },
      `@allurereport/plugin-${kind}`,
    );

    const selected = [test("passing"), test("failure", "failed")].filter(plugin.options.filter);

    expect(selected.map(({ name }) => name)).toEqual(["failure"]);
  });

  it("normalizes supported options without mutating input or unrelated fields", async () => {
    const options = { filter: "${{ test.name == 'selected' }}", title: "${{ literal }}" };
    const plugin = await resolvePlugin("awesome", options);

    const selected = plugin.options.filter(test("selected"));

    expect({ selected, original: options.filter, title: plugin.options.title }).toEqual({
      selected: true,
      original: "${{ test.name == 'selected' }}",
      title: "${{ literal }}",
    });
    expect(Reflect.get(plugin.plugin, "options")).toBe(plugin.options);
  });

  it("captures environment variables once for filtering", async () => {
    vi.stubEnv("ALLURE_PLUGIN_STATUS", "failed");
    const plugin = await resolvePlugin("csv", {
      filter: "${{ has(env.ALLURE_PLUGIN_STATUS) && test.status == env.ALLURE_PLUGIN_STATUS }}",
    });
    vi.stubEnv("ALLURE_PLUGIN_STATUS", "passed");

    const selected = [test("pass"), test("fail", "failed")].filter(plugin.options.filter);

    expect(selected.map(({ name }) => name)).toEqual(["fail"]);
  });

  it("filters Log quality-gate outcomes with a distinct result context", async () => {
    const plugin = await resolvePlugin("log", {
      qualityGateFilter: "${{ result.status == 'failed' && result.key == 'maxFailures' }}",
    });

    const outcomes = [
      { status: "passed", key: "maxFailures" },
      { status: "failed", key: "maxFailures" },
      { status: "failed", key: "minTestsCount" },
    ].filter(plugin.options.qualityGateFilter);

    expect(outcomes).toEqual([{ status: "failed", key: "maxFailures" }]);
  });

  it("preserves native callback and option identity", async () => {
    const filter = () => true;
    const options = { filter };
    const plugin = await resolvePlugin("csv", options);

    expect(plugin.options).toBe(options);
    expect(plugin.options.filter).toBe(filter);
  });

  it.each(["export", "@allurereport/plugin-csv"])("normalizes CSV expressions for %s", async (id) => {
    const plugin = await resolvePlugin(
      id,
      {
        sort: "${{ a.duration - b.duration }}",
        fields: [{ header: "${{ 'Name' }}", accessor: "${{ test.name }}" }],
      },
      id === "export" ? "@allurereport/plugin-csv" : undefined,
    );

    const rows = [
      { name: "slow", duration: 2 },
      { name: "fast", duration: 1 },
    ].sort(plugin.options.sort);
    const cells = rows.map(plugin.options.fields[0].accessor);

    expect({ header: plugin.options.fields[0].header, cells }).toEqual({ header: "Name", cells: ["fast", "slow"] });
  });

  it("reports the configured alias and nested field on invalid expressions", async () => {
    const plugin = resolvePlugin(
      "export",
      {
        fields: [
          { header: "Name", accessor: "name" },
          { header: "Error", accessor: "${{ test. }}" },
        ],
      },
      "@allurereport/plugin-csv",
    );

    await expect(plugin).rejects.toThrow('Invalid expression at plugins["export"].options.fields[1].accessor');
  });

  it("normalizes third-party declarations while preserving undeclared values and unchanged entries", async () => {
    const path = fileURLToPath(new URL("../fixtures/expression-plugin.mjs", import.meta.url));
    const unchanged = { title: "Literal", fields: [] };
    const options = {
      filter: "${{ test.status == 'failed' }}",
      sections: [
        null,
        1,
        [],
        unchanged,
        {
          title: "${{ 'Dynamic' }}",
          fields: [{ header: "${{ 'Name' }}" }, { header: "${{ 'Status' }}" }],
        },
      ],
      opaque: "${{ not an expression }}",
    };
    const original = structuredClone(options);
    const plugin = await resolvePlugin("custom", options, path);

    const selected = plugin.options.filter(test("failure", "failed"));

    expect(selected).toBe(true);
    expect(plugin.options.sections).toEqual([
      null,
      1,
      [],
      unchanged,
      {
        title: "Dynamic",
        fields: [{ header: "Name" }, { header: "Status" }],
      },
    ]);
    expect(plugin.options.sections[3]).toBe(unchanged);
    expect(plugin.options.opaque).toBe(options.opaque);
    expect(options).toEqual(original);
    expect(Reflect.get(plugin.plugin, "options")).toBe(plugin.options);
  });

  it("normalizes plugin-owned resolvers with captured env and date and preserves literal and native accessors", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T23:59:00.000Z"));
    vi.stubEnv("ALLURE_CUSTOM_SUFFIX", "-captured");
    const path = fileURLToPath(new URL("../fixtures/custom-expression-plugin.mjs", import.meta.url));
    const native = { accessor: (item: TestResult) => item.name };
    const literal = { accessor: "name" };
    const options = {
      reportName: "${{ date.isoDate }}",
      fields: [native, literal, { accessor: "${{ item.name + env.ALLURE_CUSTOM_SUFFIX + '/' + date.isoDate }}" }],
      opaque: "${{ remains literal }}",
    };

    const plugin = await resolvePlugin("custom", options, path);
    vi.stubEnv("ALLURE_CUSTOM_SUFFIX", "-changed");
    vi.setSystemTime(new Date("2026-10-31T00:01:00.000Z"));
    const value = plugin.options.fields[2].accessor(test("selected"));

    expect(value).toBe("selected-captured/2026-10-30");
    expect(plugin.options.reportName).toBe("2026-10-30");
    expect(plugin.options.fields[0]).toBe(native);
    expect(plugin.options.fields[1]).toBe(literal);
    expect(plugin.options.opaque).toBe(options.opaque);
    expect(options.fields[2].accessor).toBe("${{ item.name + env.ALLURE_CUSTOM_SUFFIX + '/' + date.isoDate }}");
  });

  it("reports the nested custom resolver path on compilation errors", async () => {
    const path = fileURLToPath(new URL("../fixtures/custom-expression-plugin.mjs", import.meta.url));

    const plugin = resolvePlugin("custom", { fields: [{ accessor: "${{ item. }}" }] }, path);

    await expect(plugin).rejects.toThrow('Invalid expression at plugins["custom"].options.fields[0].accessor');
  });

  it("reports the nested custom resolver path on deferred errors", async () => {
    const path = fileURLToPath(new URL("../fixtures/custom-expression-plugin.mjs", import.meta.url));
    const plugin = await resolvePlugin("custom", { fields: [{ accessor: "${{ item.missing }}" }] }, path);

    const evaluate = () => plugin.options.fields[0].accessor(test("selected"));

    expect(evaluate).toThrow('Invalid expression at plugins["custom"].options.fields[0].accessor');
  });

  it.each([undefined, [], "literal"])("preserves third-party collection identity for %j", async (sections) => {
    const path = fileURLToPath(new URL("../fixtures/expression-plugin.mjs", import.meta.url));
    const options = { sections };

    const plugin = await resolvePlugin("custom", options, path);

    expect(plugin.options).toBe(options);
  });

  it("preserves native callbacks and literal options on built-in aliases", async () => {
    const filter = () => true;
    const sort = () => 0;
    const options = { filter, sort, fields: [{ header: "Name", accessor: "name" }], reportName: "${{ literal }}" };

    const plugin = await resolvePlugin("export", options, "@allurereport/plugin-csv");

    expect(plugin.options).toBe(options);
  });

  it("does not reinterpret unsupported plugin options despite a builtin-like instance ID", async () => {
    const options = { filter: "${{ this remains literal }}" };
    const plugin = await resolvePlugin("csv", options, "@allurereport/plugin-progress");

    expect(plugin.options).toBe(options);
  });

  it("projects nested CSV values and maps null to empty cells", async () => {
    const fields = [
      { header: "Error", accessor: "${{ has(test.error) ? test.error.message : null }}" },
      { header: "Name", accessor: "name" },
    ];
    const plugin = await resolvePlugin("csv", { fields });
    const accessor = plugin.options.fields[0].accessor;

    const cells = [accessor({ error: { message: "quoted, failure" } }), accessor({})];

    expect(cells).toEqual(["quoted, failure", undefined]);
    expect(plugin.options.fields[1]).toBe(fields[1]);
    expect(fields[0].accessor).toBe("${{ has(test.error) ? test.error.message : null }}");
  });

  it("preserves native CSV accessors and sorting alongside expression fields", async () => {
    const accessor = (value: TestResult) => value.name;
    const sort = (a: TestResult, b: TestResult) => a.name.localeCompare(b.name);
    const plugin = await resolvePlugin("csv", {
      fields: [
        { header: "Name", accessor },
        { header: "Status", accessor: "${{ test.status }}" },
      ],
      sort,
    });

    expect(plugin.options.fields[0].accessor).toBe(accessor);
    expect(plugin.options.sort).toBe(sort);
  });

  it("rejects malformed filters during configuration resolution with their path", async () => {
    await expect(resolvePlugin("csv", { filter: "${{ test. }}" })).rejects.toThrow('plugins["csv"].options.filter');
  });

  it("reports runtime filter failures instead of silently dropping tests", async () => {
    const plugin = await resolvePlugin("csv", { filter: "${{ test.error.message == 'failure' }}" });

    expect(() => plugin.options.filter(test("missing error"))).toThrow('plugins["csv"].options.filter');
  });
});
