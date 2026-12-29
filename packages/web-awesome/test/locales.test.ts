import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { attachment, step } from "allure-js-commons";
import { describe, expect, it } from "vite-plus/test";

const __dirname = dirname(fileURLToPath(import.meta.url));
const localesDir = join(__dirname, "../src/locales");

describe("awesome locales", () => {
  it("defines run trend labels for every locale", () => {
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));

    localeFiles.forEach((file) => {
      const { charts } = JSON.parse(readFileSync(join(localesDir, file), "utf8"));

      expect(charts.durationTrend.title, file).toEqual(expect.stringMatching(/\S/));
      expect(charts.durationTrend.value, file).toContain("format_duration");
      expect(charts.retriesTrend.retry, file).toEqual(expect.stringMatching(/\S/));
      expect(charts.categoriesTrend.title, file).toEqual(expect.stringMatching(/\S/));
      expect(charts.runTrend.ticks.history, file).toContain("timestamp_date");
    });
  });

  it("defines attempt labels for every locale", () => {
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));

    localeFiles.forEach((file) => {
      const { ui, controls } = JSON.parse(readFileSync(join(localesDir, file), "utf8"));

      expect(ui.attempt, file).toContain("{{attempt}}");
      expect(ui.attempt, file).toContain("{{total}}");
      expect(ui["attempt-number"], file).toContain("{{attempt}}");
      expect([ui["attempt-number"], ui["attempt-final"], ui["final-result"]], file).toEqual(
        Array(3).fill(expect.stringMatching(/\S/)),
      );
      expect([controls.prevAttempt, controls.nextAttempt, controls.openAttempt], file).toEqual(
        Array(3).fill(expect.stringMatching(/\S/)),
      );
    });
  });

  it("defines metrics labels for every locale", () => {
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));

    expect(localeFiles.length).toBeGreaterThan(0);

    return step("verify metrics labels in every awesome locale", async () => {
      await attachment("checked locales", localeFiles.join("\n"), "text/plain");

      localeFiles.forEach((file) => {
        const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8"));

        expect(locale.sections.metrics, file).toEqual(expect.any(String));
        expect(locale.empty["no-metrics-results"], file).toEqual(expect.any(String));
        expect(locale.charts.metrics, file).toEqual(
          expect.objectContaining({
            title: expect.any(String),
            summary: expect.any(String),
            phaseSummary: expect.any(String),
            currentValues: expect.any(String),
            historyTitle: expect.any(String),
            noHistory: expect.any(String),
            date: expect.any(String),
            groups: {
              other: expect.any(String),
            },
            table: {
              metric: expect.any(String),
              phase: expect.any(String),
              count: expect.any(String),
              total: expect.any(String),
              avg: expect.any(String),
              min: expect.any(String),
              max: expect.any(String),
              value: expect.any(String),
              delta: expect.any(String),
              trend: expect.any(String),
              source: expect.any(String),
              report: expect.any(String),
              date: expect.any(String),
            },
          }),
        );
      });
    });
  });
  it("defines the labels of the overview and metadata link actions for every locale", () => {
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));

    return step("verify link labels in every awesome locale", async () => {
      localeFiles.forEach((file) => {
        const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8"));

        expect(locale.controls.backToOverview, file).toEqual(expect.any(String));
        expect(locale.controls.collapseAllPartial, file).toEqual(expect.any(String));
        expect(locale.controls.collapseToDefault, file).toEqual(expect.any(String));
        expect(locale.controls.expandFirstLevel, file).toEqual(expect.any(String));
        expect(locale.controls.collapseToFirstLevel, file).toEqual(expect.any(String));
        expect(locale.ui["open-link"], file).toEqual(expect.any(String));
        expect(locale.ui["copy-link"], file).toEqual(expect.any(String));
      });
    });
  });

  it("defines lazy loading errors and retry actions for every locale", () => {
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));

    expect(localeFiles.length).toBeGreaterThan(0);

    return step("verify localized lazy loading recovery labels", async () => {
      await attachment("checked locales", localeFiles.join("\n"), "text/plain");
      for (const file of localeFiles) {
        const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8"));
        for (const key of [
          "controls.retry",
          "controls.loadAttachmentViewerError",
          "controls.loadComparisonError",
          "charts.retry",
          "charts.loadError",
        ]) {
          const [namespace, name] = key.split(".");
          const value = locale[namespace]?.[name];
          expect(value, `${file}: ${key}`).toEqual(expect.any(String));
          expect(value.trim().length, `${file}: ${key}`).toBeGreaterThan(0);
        }
      }
    });
  });

  it("defines muted resolution state labels for every locale", () => {
    const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));

    expect(localeFiles.length).toBeGreaterThan(0);

    return step("verify muted resolution state labels in every awesome locale", async () => {
      await attachment("checked locales", localeFiles.join("\n"), "text/plain");

      localeFiles.forEach((file) => {
        const locale = JSON.parse(readFileSync(join(localesDir, file), "utf8"));

        expect(locale.filters.resolutions.state, file).toEqual(
          expect.objectContaining({
            active: expect.any(String),
            outdated: expect.any(String),
            permanent: expect.any(String),
            outdatedDescription: expect.any(String),
            permanentDescription: expect.any(String),
          }),
        );
      });
    });
  });
});

it("defines diff trend summaries and comparisons in every locale", () => {
  const localeFiles = readdirSync(localesDir).filter((file) => file.endsWith(".json"));
  expect(localeFiles.length).toBeGreaterThan(0);
  for (const file of localeFiles) {
    const { charts } = JSON.parse(readFileSync(join(localesDir, file), "utf8"));
    for (const value of [
      charts.statusTransitions?.legend?.cumulativeTrend,
      charts.statusTransitions?.legend?.diffTrend,
      charts.testBaseGrowthDynamics?.legend?.cumulativeTrend,
      charts.testBaseGrowthDynamics?.legend?.diffTrend,
      charts.trendDetails?.netChange,
      charts.trendDetails?.cumulativeChange,
      charts.trendDetails?.observed,
      charts.trendDetails?.estimate,
      charts.testBaseGrowthDynamics?.tooltips?.newTests,
      charts.testBaseGrowthDynamics?.tooltips?.removedTests,
      charts.trendDetails?.noChanges,
      charts.testBaseGrowthDynamics?.tooltips?.number,
      charts.testBaseGrowthDynamics?.tooltips?.statusCount,
    ]) {
      expect(value, file).toEqual(expect.any(String));
      expect(value.trim().length, file).toBeGreaterThan(0);
    }
    for (const key of ["growthRate", "growthShift", "statusRate", "statusShift"]) {
      const messages = charts.trendDetails?.[key];
      for (const direction of ["rising", "falling"]) {
        expect(messages?.[direction], `${file}: ${key}.${direction}`).toContain(
          "{{value, number(maximumFractionDigits: 1)}}",
        );
      }
      expect(messages?.steady, `${file}: ${key}.steady`).toEqual(expect.stringMatching(/\S/));
    }
    const { comparisonCount, ...pluralDetails } = charts.trendDetails;
    for (const category of new Intl.PluralRules(file.slice(0, -5)).resolvedOptions().pluralCategories) {
      expect(comparisonCount ?? pluralDetails[`comparisonCount_${category}`], file).toContain("{{count, number}}");
    }
    expect(charts.trendDetails?.number, file).toContain("number(signDisplay: exceptZero; maximumFractionDigits: 1)");
  }
});
