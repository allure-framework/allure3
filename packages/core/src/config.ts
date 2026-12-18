import { readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import * as process from "node:process";

import {
  validateEnvironmentName,
  validateFlakinessScoringOptions,
  validateMetricsConfig,
} from "@allurereport/core-api";
import { type NameContext, createNameContext, resolveName } from "@allurereport/core-api/expression";
import type { PluginConstructor, PluginConstructorContext, PluginDescriptor } from "@allurereport/plugin-api";
import { parse } from "yaml";

import type { AllureConfig as Config, FullConfig, PluginInstance } from "./api.js";
import { resolveAllureService } from "./config/allureService.js";
import { resolveCategories } from "./config/categories.js";
import { resolveEnvironments } from "./config/environments.js";
import {
  findUnsupportedCoreExpressions,
  findUnsupportedExpressions,
  supportsPluginExpression,
} from "./config/expressionWarnings.js";
import { resolveHideLabels } from "./config/hideLabels.js";
import { resolvePluginOptions } from "./config/pluginOptions.js";
import { resolveQualityGate } from "./config/qualityGate.js";
import { FileSystemReportFiles } from "./plugin.js";
import { DEFAULT_KNOWN_ISSUES_PATH, resolveExactIssuesFilePath, validateResolutionsConfig } from "./resolutions.js";
import {
  createDynamicEnvironmentResolver,
  environmentIdentityById,
  environmentIdentityByName,
  validateAllowedEnvironmentIds,
  normalizeEnvironmentDescriptorMap,
  validateAllowedEnvironmentId,
} from "./utils/environment.js";
import { importWrapper, isPackageEntry, resolveModulePath } from "./utils/module.js";
import { assertNodeSupportsTsConfig } from "./utils/nodeVersion.js";
import { normalizeImportPath } from "./utils/path.js";
import { normalizeResultsDir } from "./utils/resultsDir.js";
import { assertValidPluginIdForWindows, isWindows } from "./utils/windows.js";

export interface ConfigOverride {
  cwd?: string;
  name?: Config["name"];
  output?: Config["output"];
  dump?: Config["dump"];
  open?: Config["open"];
  port?: Config["port"];
  host?: Config["host"];
  hideLabels?: Config["hideLabels"];
  historyPath?: Config["historyPath"];
  historyBaseUrl?: Config["historyBaseUrl"];
  historyLimit?: Config["historyLimit"];
  resolutions?: Pick<NonNullable<Config["resolutions"]>, "knownIssuesPath">;
  plugins?: Config["plugins"];
}

const CONFIG_FILENAMES = [
  "allurerc.js",
  "allurerc.mjs",
  "allurerc.cjs",
  "allurerc.ts",
  "allurerc.mts",
  "allurerc.cts",
  "allurerc.json",
  "allurerc.yaml",
  "allurerc.yml",
] as const;
const DEFAULT_CONFIG: Config = {} as const;

export const isAgentDescriptor = (value: string | undefined) => {
  return value === "agent" || value === "@allurereport/plugin-agent";
};

export const hasConfiguredAgent = (plugins: Record<string, PluginDescriptor>) => {
  return Object.entries(plugins).some(
    ([key, descriptor]) => isAgentDescriptor(key) || isAgentDescriptor(descriptor.import),
  );
};

/**
 * Ensures a plugin id is safe as a single path segment
 */
export const assertValidPluginId = (id: string): void => {
  if (id.length === 0) {
    throw new Error("Invalid plugin id: must not be empty");
  }

  if (id === "." || id === "..") {
    throw new Error(`Invalid plugin id ${JSON.stringify(id)}: must not be "." or ".."`);
  }

  if (id.includes("..")) {
    throw new Error(`Invalid plugin id ${JSON.stringify(id)}: must not contain ".."`);
  }

  if (/[/\\]/.test(id)) {
    throw new Error(`Invalid plugin id ${JSON.stringify(id)}: must not contain path separators`);
  }

  if (isWindows()) {
    assertValidPluginIdForWindows(id);
  }
};

export const getPluginId = (key: string): string => {
  const trimmed = key.trim();

  if (trimmed.length === 0) {
    throw new Error(`Invalid plugin key ${JSON.stringify(key)}: must not be empty or whitespace-only`);
  }

  const id = trimmed.replace(/^@.*\//, "").replace(/[/\\]/g, "-");

  assertValidPluginId(id);

  return id;
};

/**
 * Tries to find the well-known config file in the given cwd or uses the provided config path
 * @param cwd
 * @param configPath
 */
export const findConfig = async (cwd: string, configPath?: string) => {
  if (configPath) {
    const resolved = resolve(cwd, configPath);

    try {
      const stats = await stat(resolved);

      if (stats.isFile()) {
        return resolved;
      }
    } catch {}

    throw new Error(`invalid config path ${resolved}: not a regular file`);
  }

  for (const configFilename of CONFIG_FILENAMES) {
    const resolved = resolve(cwd, configFilename);

    try {
      const stats = await stat(resolved);

      if (stats.isFile()) {
        return resolved;
      }
    } catch {
      // ignore
    }
  }
};

/**
 * Validates the provided config
 * At this moment supports unknown fields check only
 * @example
 * ```js
 * validateConfig({ name: "Allure" }) // { valid: true }
 * validateConfig({ name: "Allure", unknownField: "value" }) // { valid: false, fields: ["unknownField"] }
 * ```
 * @param config
 */
export const validateConfig = (config: Config) => {
  const supportedFields = [
    "name",
    "output",
    "open",
    "port",
    "host",
    "hideLabels",
    "historyPath",
    "historyBaseUrl",
    "historyLimit",
    "flakyDetection",
    "resolutions",
    "plugins",
    "defaultLabels",
    "variables",
    "environment",
    "allowedEnvironments",
    "environments",
    "dynamicEnvironments",
    "appendHistory",
    "qualityGate",
    "metrics",
    "performance",
    "allureService",
    "testops",
    "categories",
    "globalAttachments",
    "resultsDir",
    "dump",
  ] as const;
  const unsupportedFields = Object.keys(config).filter(
    (key) => !supportedFields.includes(key as (typeof supportedFields)[number]),
  );

  return {
    valid: unsupportedFields.length === 0,
    fields: unsupportedFields,
  };
};

/**
 * Loads the yaml config from the given path
 * If the file does not exist, returns the default config
 * @param configPath
 */
export const loadYamlConfig = async (configPath: string): Promise<Config> => {
  try {
    const rawConfig = await readFile(configPath, "utf-8");
    const parsedConfig = parse(rawConfig) as Config;

    return parsedConfig || DEFAULT_CONFIG;
  } catch (err) {
    if ((err as any)?.code === "ENOENT") {
      return DEFAULT_CONFIG;
    }

    throw err;
  }
};

/**
 * Loads the json config from the given path
 * If the file does not exist, returns the default config
 * @param configPath
 */
export const loadJsonConfig = async (configPath: string): Promise<Config> => {
  try {
    const rawConfig = await readFile(configPath, "utf-8");
    const parsedConfig = JSON.parse(rawConfig) as Config;

    return parsedConfig || DEFAULT_CONFIG;
  } catch (err) {
    if ((err as any)?.code === "ENOENT") {
      return DEFAULT_CONFIG;
    }

    throw err;
  }
};

/**
 * Loads the javascript config from the given path
 * @param configPath
 */
export const loadJsConfig = async (configPath: string): Promise<Config> => {
  return (await import(normalizeImportPath(configPath))).default;
};

/**
 * Loads the TypeScript config from the given path via Node native type stripping
 * @param configPath
 */
export const loadTsConfig = async (configPath: string): Promise<Config> => {
  assertNodeSupportsTsConfig();

  return loadJsConfig(configPath);
};

const resolveConfigEnvironments = (config: Config, context: NameContext) => {
  const errors: string[] = [];
  const {
    ids: allowedEnvironments,
    idsSet: allowedEnvironmentIds,
    errors: allowedEnvironmentErrors,
  } = validateAllowedEnvironmentIds(config.allowedEnvironments, "config.allowedEnvironments");
  const { normalized: environments, errors: environmentErrors } = normalizeEnvironmentDescriptorMap(
    resolveEnvironments(config.environments, context) ?? {},
    "config.environments",
  );
  let environment: string | undefined;

  errors.push(...allowedEnvironmentErrors, ...environmentErrors);

  if (config.environment !== undefined) {
    const environmentResult = validateEnvironmentName(config.environment);

    if (!environmentResult.valid) {
      errors.push(`environment ${environmentResult.reason}`);
    } else {
      const normalizedEnvironment = environmentResult.normalized;

      environment =
        environmentIdentityById(environments, normalizedEnvironment)?.id ??
        environmentIdentityByName(environments, normalizedEnvironment)?.id ??
        normalizedEnvironment;

      const allowedEnvironmentError = validateAllowedEnvironmentId(environment, allowedEnvironmentIds, "config");

      if (allowedEnvironmentError) {
        throw new Error(`The provided Allure config contains invalid environments: ${allowedEnvironmentError}`);
      }
    }
  }

  for (const environmentId of Object.keys(environments)) {
    const allowedEnvironmentError = validateAllowedEnvironmentId(
      environmentId,
      allowedEnvironmentIds,
      "config.environments",
    );

    if (allowedEnvironmentError) {
      throw new Error(`The provided Allure config contains invalid environments: ${allowedEnvironmentError}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`The provided Allure config contains invalid environments: ${errors.join("; ")}`);
  }

  return {
    environments,
    environment,
    allowedEnvironments,
  };
};

const validateFlakyDetectionConfig = (config: Config["flakyDetection"]) => {
  if (config === undefined) {
    return;
  }

  const { historyDepth, includePassedTests, stabilizationPeriod } = config;

  if (historyDepth !== undefined && (!Number.isInteger(historyDepth) || historyDepth < -1)) {
    throw new Error("flakyDetection.historyDepth must be an integer greater than or equal to -1");
  }

  if (stabilizationPeriod !== undefined && (!Number.isInteger(stabilizationPeriod) || stabilizationPeriod < 1)) {
    throw new Error("flakyDetection.stabilizationPeriod must be a positive integer");
  }

  if (includePassedTests !== undefined && typeof includePassedTests !== "boolean") {
    throw new TypeError("flakyDetection.includePassedTests must be a boolean");
  }
  validateFlakinessScoringOptions(config, "flakyDetection");
};

const printedExpressionWarnings = new Set<string>();

const warnUnsupportedExpression = (path: string, source = ""): void => {
  const message = `Dynamic expressions are not supported at ${path}${source}; the value will not be evaluated.`;
  if (!printedExpressionWarnings.has(message)) {
    printedExpressionWarnings.add(message);
    console.warn(message);
  }
};

export const resolveConfig = async (config: Config, override: ConfigOverride = {}): Promise<FullConfig> => {
  const validationResult = validateConfig(config);

  if (!validationResult.valid) {
    throw new Error(`The provided Allure config contains unsupported fields: ${validationResult.fields.join(", ")}`);
  }

  for (const path of findUnsupportedCoreExpressions(config, override)) {
    const source = path === "config.name" && override.name != null ? " (report-name override)" : "";
    warnUnsupportedExpression(path, source);
  }

  validateResolutionsConfig(config.resolutions);
  validateFlakyDetectionConfig(config.flakyDetection);
  const metrics = config.metrics ?? config.performance;
  validateMetricsConfig(metrics);

  const nameContext = createNameContext();
  const { environments, environment, allowedEnvironments } = resolveConfigEnvironments(config, nameContext);

  // Keep override precedence in sync with CORE_CONFIG_NULLISH_OVERRIDE_KEYS and
  // findUnsupportedCoreExpressions in config/expressionWarnings.ts.
  const name = override.name ?? resolveName(config.name ?? "Allure Report", "name", nameContext)!;
  const open = override.open ?? config.open ?? false;
  const port = override.port ?? config.port ?? undefined;
  const host = override.host ?? config.host ?? undefined;
  const hideLabels = resolveHideLabels(override.hideLabels ?? config.hideLabels);
  const historyPath = override.historyPath ?? config.historyPath;
  const historyBaseUrl = override.historyBaseUrl ?? config.historyBaseUrl;
  const historyLimit = override.historyLimit ?? config.historyLimit;
  const dump = override.dump ?? config.dump;
  const appendHistory = config.appendHistory ?? true;
  const configuredKnownIssuesPath = override.resolutions?.knownIssuesPath ?? config.resolutions?.knownIssuesPath;
  const knownIssuesPathInput =
    configuredKnownIssuesPath ?? (config.resolutions ? DEFAULT_KNOWN_ISSUES_PATH : undefined);
  const knownIssuesPath = await resolveExactIssuesFilePath(knownIssuesPathInput, "known issues");
  const resolutions =
    config.resolutions || override.resolutions?.knownIssuesPath !== undefined
      ? { ...(config.resolutions ?? { rules: [] }), knownIssuesPath }
      : undefined;
  const output = resolve(override.output ?? config.output ?? "./allure-report");
  const cwd = resolve(override.cwd ?? process.cwd());
  const variables = config.variables ?? {};
  const resultsDir = normalizeResultsDir(config.resultsDir);
  const pluginInstances =
    override.plugins === undefined
      ? await resolvePlugins(config.plugins ?? {}, nameContext, dump, config.testops)
      : Object.keys(override.plugins).length
        ? await resolvePlugins(override.plugins, nameContext, dump)
        : [];

  return {
    name,
    cwd,
    output,
    open,
    port,
    host,
    hideLabels,
    resolutions,
    environment,
    allowedEnvironments,
    variables,
    environments,
    dynamicEnvironments: createDynamicEnvironmentResolver(config.dynamicEnvironments),
    appendHistory,
    historyLimit,
    flakyDetection: config.flakyDetection,
    historyPath: historyPath ? resolve(historyPath) : undefined,
    historyBaseUrl,
    dump,
    reportFiles: new FileSystemReportFiles(output),
    plugins: pluginInstances,
    defaultLabels: config.defaultLabels ?? {},
    qualityGate: resolveQualityGate(config.qualityGate),
    metrics,
    performance: config.performance,
    allureService: resolveAllureService(config.allureService, nameContext.env),
    categories: resolveCategories(config.categories, nameContext),
    globalAttachments: config.globalAttachments,
    ...(resultsDir.length ? { resultsDir } : {}),
  };
};

/**
 * Tries to read Allure Runtime configuration file in given cwd
 * If config path is not provided, tries to find well-known config file
 * Supports javascript, typescript, json and yaml config files
 * If nothing is found returns an empty config
 * @param cwd
 * @param configPath
 * @param override
 */
export const readConfig = async (
  cwd: string = process.cwd(),
  configPath?: string,
  override?: ConfigOverride,
): Promise<FullConfig> => {
  const cfg = (await findConfig(cwd, configPath)) ?? "";
  let config: Config;

  switch (extname(cfg)) {
    case ".json":
      config = await loadJsonConfig(cfg);
      break;
    case ".yaml":
    case ".yml":
      config = await loadYamlConfig(cfg);
      break;
    case ".js":
    case ".cjs":
    case ".mjs":
      config = await loadJsConfig(cfg);
      break;
    case ".ts":
    case ".cts":
    case ".mts":
      config = await loadTsConfig(cfg);
      break;
    default:
      config = DEFAULT_CONFIG;
  }

  const fullConfig = await resolveConfig(config, { ...override, cwd });

  return fullConfig;
};

export const readRawConfig = async (cwd: string = process.cwd(), configPath?: string): Promise<Config> => {
  const cfg = (await findConfig(cwd, configPath)) ?? "";

  switch (extname(cfg)) {
    case ".json":
      return loadJsonConfig(cfg);
    case ".yaml":
    case ".yml":
      return loadYamlConfig(cfg);
    case ".js":
    case ".cjs":
    case ".mjs":
      return loadJsConfig(cfg);
    case ".ts":
    case ".cts":
    case ".mts":
      return loadTsConfig(cfg);
    default:
      return DEFAULT_CONFIG;
  }
};

/**
 * Returns the plugin instance that matches the given predicate
 * If there are more than one instance that matches the predicate, returns the first one
 * @param config
 * @param predicate
 */
export const getPluginInstance = (config: FullConfig, predicate: (plugin: PluginInstance) => boolean) => {
  return config?.plugins?.find(predicate);
};

/**
 * Checks if the error is a module not found error
 *
 * @see https://nodejs.org/api/errors.html#err-module-not-found
 */
const isModuleNotFoundError = (err: unknown): err is Error & { code: "ERR_MODULE_NOT_FOUND" | "MODULE_NOT_FOUND" } => {
  return (
    err instanceof Error && "code" in err && (err.code === "ERR_MODULE_NOT_FOUND" || err.code === "MODULE_NOT_FOUND")
  );
};

const coreTestOpsImport = "@allurereport/core/testops";
const legacyTestOpsImport = "@allurereport/plugin-testops";
const testOpsImports = new Set(["testops", legacyTestOpsImport, coreTestOpsImport]);

const withPluginEntry = async <T>(path: string, load: (entry: string) => T | Promise<T>): Promise<T> => {
  if (!path.startsWith("@allurereport/plugin-")) {
    try {
      return await load(resolveModulePath(`@allurereport/plugin-${path}`));
    } catch (err) {
      if (!isModuleNotFoundError(err)) {
        throw err;
      }
    }
  }

  try {
    return await load(resolveModulePath(path));
  } catch {
    throw new Error(`Cannot resolve plugin: ${path}`);
  }
};

const isTestOpsEntry = (entry: string) =>
  isPackageEntry(entry, legacyTestOpsImport) || isPackageEntry(entry, coreTestOpsImport);

const resolvePluginModule = async (path: string, skipTestOps = false) =>
  withPluginEntry(path, async (entry) => {
    const isTestOps = path === coreTestOpsImport || isTestOpsEntry(entry);

    // A native override replaces the legacy uploader before its module is evaluated.
    if (isTestOps && skipTestOps) {
      return undefined;
    }

    const Plugin: PluginConstructor = (await importWrapper(entry)).default;

    return { Plugin, isTestOps };
  });

export const resolvePlugin = async (path: string): Promise<PluginConstructor> =>
  (await resolvePluginModule(path))!.Plugin;

const testOpsOptionKeys = [
  "endpoint",
  "accessToken",
  "projectId",
  "launchName",
  "launchTags",
  "autocloseLaunch",
  "uploadTestResults",
  "uploadQualityGateResults",
  "reopenClosedLaunch",
  "launchId",
  "gitFlow",
  "ancestorLimit",
  "filter",
  "limit",
  "uploadRateLimit",
] as const satisfies readonly (keyof NonNullable<Config["testops"]>)[];

const resolvePlugins = async (
  configured: Record<string, PluginDescriptor>,
  context: NameContext,
  dump: string | undefined,
  testops?: Config["testops"],
) => {
  if (testops !== undefined && (testops === null || typeof testops !== "object" || Array.isArray(testops))) {
    throw new TypeError("testops must be a configuration object");
  }

  const enabled = testops?.enabled;

  if (enabled !== undefined && typeof enabled !== "boolean") {
    throw new TypeError("testops.enabled must be a boolean");
  }

  const nativePlugin = testops && enabled !== false ? await resolvePlugin(coreTestOpsImport) : undefined;
  let testOpsConstructor = nativePlugin;
  const pluginInstances: PluginInstance[] = [];
  let hasDisabledPlugin = false;

  const addPlugin = async (id: string, pluginConfig: PluginDescriptor, native?: PluginConstructor) => {
    const descriptor = { import: pluginConfig.import, enabled: pluginConfig.enabled };
    const pluginImport = descriptor.import ?? id;
    const knownTestOps = testOpsImports.has(pluginImport);

    if (!native && testops && knownTestOps) {
      return;
    }

    const pluginId = getPluginId(id);

    for (const path of findUnsupportedExpressions(descriptor, () => false, ["plugins", id])) {
      warnUnsupportedExpression(path);
    }

    const resolved = native
      ? { Plugin: native, isTestOps: true }
      : await resolvePluginModule(knownTestOps ? coreTestOpsImport : pluginImport, !!testops);

    if (!resolved) {
      return;
    }

    // A custom entry can re-export TestOps. Compare constructors even when the override disables uploads.
    if (!native && testops && id in configured) {
      testOpsConstructor ??= await resolvePlugin(coreTestOpsImport);
      if (resolved.Plugin === testOpsConstructor) {
        return;
      }
    }
    const { Plugin, isTestOps } = resolved;

    if (dump && Plugin.supportsDump !== true) {
      return;
    }

    const rawOptions = pluginConfig.options;
    const optionsPath = native ? ["testops"] : ["plugins", id, "options"];

    for (const path of findUnsupportedExpressions(
      rawOptions,
      (segments) => supportsPluginExpression(Plugin.configExpressions, segments.slice(optionsPath.length)),
      optionsPath,
    )) {
      warnUnsupportedExpression(path);
    }

    const options = resolvePluginOptions(
      isTestOps ? (rawOptions ?? {}) : rawOptions,
      Plugin.configExpressions,
      native ? "testops" : `plugins[${JSON.stringify(id)}].options`,
      context,
    );

    const constructorContext: PluginConstructorContext = {};

    if ("enabled" in pluginConfig) {
      constructorContext.enabled = descriptor.enabled;
    }

    pluginInstances.push({
      id: pluginId,
      enabled: descriptor.enabled ?? true,
      options: options ?? {},
      plugin: new Plugin(options, constructorContext),
    });
  };

  // Historically, appending the default agent copied only own descriptors. An explicit agent kept the prototype.
  const hasAgent = hasConfiguredAgent(configured);
  const plugins = hasAgent ? configured : { ...configured };

  for (const id in plugins) {
    const descriptor = plugins[id];
    if (descriptor.enabled === false) {
      if (testops) {
        const path = descriptor.import ?? id;
        // Check aliases without evaluating disabled modules. Missing plugins can stay disabled.
        if (testOpsImports.has(path) || (await withPluginEntry(path, isTestOpsEntry).catch(() => false))) {
          continue;
        }
      }
      hasDisabledPlugin = true;
      continue;
    }
    await addPlugin(id, descriptor);
  }

  // An explicitly disabled plugin must not be replaced with a default report.
  if (!pluginInstances.length && !hasDisabledPlugin) {
    await addPlugin("awesome", { options: {} });
  }

  if (testops && nativePlugin && (!dump || nativePlugin.supportsDump === true)) {
    const ids = new Set(pluginInstances.map(({ id }) => id));
    let id = "testops";

    for (let i = 2; ids.has(id); i++) {
      id = `testops-${i}`;
    }

    // JS configs can expose supported options as non-enumerable properties or prototype getters.
    const keys = new Set([...Object.keys(testops), ...testOpsOptionKeys]);
    keys.delete("enabled");
    const options = Object.fromEntries(
      [...keys].filter((key) => key in testops).map((key) => [key, Reflect.get(testops, key)]),
    );

    await addPlugin(
      id,
      { import: coreTestOpsImport, options, ...(enabled === undefined ? {} : { enabled }) },
      nativePlugin,
    );
  }

  if (!hasAgent) {
    await addPlugin("agent", { options: {} });
  }

  return pluginInstances;
};
