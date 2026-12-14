import { describe, expect, it } from "vite-plus/test";

import type { ReportContext } from "../src/reportContext.js";
import { renderReportSummaryMarkdown } from "../src/reportMarkdown.js";

const context = (overrides: Partial<ReportContext> = {}): ReportContext => ({
  reports: [],
  totals: {
    stats: {
      failed: 0,
      broken: 0,
      passed: 0,
      skipped: 0,
      unknown: 0,
      total: 0,
    },
    flags: {
      new: 0,
      flaky: 0,
      retry: 0,
    },
    resolutions: {
      issues: 0,
      muted: 0,
      accepted: 0,
    },
    duration: 0,
  },
  environments: [],
  artifacts: [],
  ...overrides,
});

describe("report markdown", () => {
  it("renders an aggregate summary table grouped by environments and report links below the table", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Awesome report",
            plugin: "Awesome",
            remoteHref: "https://example.org/awesome",
            stats: { total: 128989, passed: 128900, failed: 39, broken: 25, skipped: 16, unknown: 9 },
            status: "failed",
            duration: 141_000,
          },
          {
            name: "Classic report",
            plugin: "Classic",
            remoteHref: "https://example.org/classic",
            stats: { total: 128989, passed: 128900, failed: 39, broken: 25, skipped: 16, unknown: 9 },
            status: "failed",
            duration: 141_000,
          },
          {
            name: "Launch",
            plugin: "TestOps",
            pluginId: "testops",
            remoteHref: "https://testops.example.org/launch/1",
            stats: { total: 128989, passed: 128900, failed: 39, broken: 25, skipped: 16, unknown: 9 },
            status: "failed",
            duration: 141_000,
          },
        ],
        totals: {
          stats: { total: 128989, passed: 128900, failed: 39, broken: 25, skipped: 16, unknown: 9 },
          flags: { new: 128, flaky: 0, retry: 1 },
          resolutions: { issues: 2, muted: 1, accepted: 1 },
          duration: 141_000,
        },
        environments: [
          {
            name: "Chrome on Ubuntu",
            stats: { total: 64000, passed: 63950, failed: 30, broken: 10, skipped: 7, unknown: 3 },
            flags: { new: 60, flaky: 0, retry: 1 },
            duration: 70_000,
          },
          {
            name: "Firefox on Windows",
            stats: { total: 64989, passed: 64950, failed: 9, broken: 15, skipped: 9, unknown: 6 },
            flags: { new: 68, flaky: 0, retry: 0 },
            duration: 71_000,
          },
        ],
        artifacts: [
          { name: "allure-results-linux.zip", path: "allure-results-linux.zip" },
          { name: "stage.log", path: "logs/stage.log" },
        ],
      }),
    );

    expect(markdown).toBe(`# Allure Report Summary

| &nbsp;&nbsp;&nbsp;&nbsp; | Environment | Duration | Stats | Resolutions | New | Flaky | Retry |
| --- | --- | --- | --- | --- | --- | --- | --- |
| <img src="https://allurecharts.qameta.workers.dev/pie?passed=128900&failed=39&broken=25&skipped=16&unknown=9&size=32" width="28px" height="28px" />&nbsp;&nbsp;&nbsp;&nbsp; | All tests | 2m 21s | <img alt="Passed tests" src="https://allurecharts.qameta.workers.dev/dot?type=passed&size=8" width="8" height="8" />&#8288;&nbsp;128900<br><img alt="Failed tests" src="https://allurecharts.qameta.workers.dev/dot?type=failed&size=8" width="8" height="8" />&#8288;&nbsp;39<br><img alt="Broken tests" src="https://allurecharts.qameta.workers.dev/dot?type=broken&size=8" width="8" height="8" />&#8288;&nbsp;25<br><img alt="Skipped tests" src="https://allurecharts.qameta.workers.dev/dot?type=skipped&size=8" width="8" height="8" />&#8288;&nbsp;16<br><img alt="Unknown tests" src="https://allurecharts.qameta.workers.dev/dot?type=unknown&size=8" width="8" height="8" />&#8288;&nbsp;9 | Issues: 2<br>Muted: 1<br>Accepted: 1 | <a href="https://example.org/awesome?transition=new">128</a> | 0 | <a href="https://example.org/awesome?retry=true">1</a> |
| <img src="https://allurecharts.qameta.workers.dev/pie?passed=63950&failed=30&broken=10&skipped=7&unknown=3&size=32" width="28px" height="28px" />&nbsp;&nbsp;&nbsp;&nbsp; | Chrome on Ubuntu | 1m 10s | <img alt="Passed tests" src="https://allurecharts.qameta.workers.dev/dot?type=passed&size=8" width="8" height="8" />&#8288;&nbsp;63950<br><img alt="Failed tests" src="https://allurecharts.qameta.workers.dev/dot?type=failed&size=8" width="8" height="8" />&#8288;&nbsp;30<br><img alt="Broken tests" src="https://allurecharts.qameta.workers.dev/dot?type=broken&size=8" width="8" height="8" />&#8288;&nbsp;10<br><img alt="Skipped tests" src="https://allurecharts.qameta.workers.dev/dot?type=skipped&size=8" width="8" height="8" />&#8288;&nbsp;7<br><img alt="Unknown tests" src="https://allurecharts.qameta.workers.dev/dot?type=unknown&size=8" width="8" height="8" />&#8288;&nbsp;3 |  | <a href="https://example.org/awesome?transition=new">60</a> | 0 | <a href="https://example.org/awesome?retry=true">1</a> |
| <img src="https://allurecharts.qameta.workers.dev/pie?passed=64950&failed=9&broken=15&skipped=9&unknown=6&size=32" width="28px" height="28px" />&nbsp;&nbsp;&nbsp;&nbsp; | Firefox on Windows | 1m 11s | <img alt="Passed tests" src="https://allurecharts.qameta.workers.dev/dot?type=passed&size=8" width="8" height="8" />&#8288;&nbsp;64950<br><img alt="Failed tests" src="https://allurecharts.qameta.workers.dev/dot?type=failed&size=8" width="8" height="8" />&#8288;&nbsp;9<br><img alt="Broken tests" src="https://allurecharts.qameta.workers.dev/dot?type=broken&size=8" width="8" height="8" />&#8288;&nbsp;15<br><img alt="Skipped tests" src="https://allurecharts.qameta.workers.dev/dot?type=skipped&size=8" width="8" height="8" />&#8288;&nbsp;9<br><img alt="Unknown tests" src="https://allurecharts.qameta.workers.dev/dot?type=unknown&size=8" width="8" height="8" />&#8288;&nbsp;6 |  | <a href="https://example.org/awesome?transition=new">68</a> | 0 | 0 |

**Reports:** <a href="https://example.org/awesome">Awesome</a>, <a href="https://example.org/classic">Classic</a>

**Allure TestOps:** <a href="https://testops.example.org/launch/1">Launch</a>

<details>
<summary>Artifacts used (2)</summary>

- <code>allure-results-linux.zip</code>
- <code>logs/stage.log</code>

</details>
`);
  });

  it("omits the New column on the first run without comparison history", () => {
    const stats = { total: 3, passed: 3, failed: 0, broken: 0, skipped: 0, unknown: 0 };
    const flags = { new: 3, flaky: 1, retry: 2 };
    const duration = 10;
    const input = context({
      reports: [{ name: "Awesome", stats, status: "passed", duration, hasComparisonHistory: false }],
      totals: { stats, flags, duration, resolutions: { issues: 0, muted: 0, accepted: 0 } },
      environments: [{ name: "Linux", stats, flags, duration }],
    });

    const markdown = renderReportSummaryMarkdown(input);
    const [header, divider, ...rows] = markdown.split("\n").filter((line) => line.startsWith("|"));

    expect(header).toBe("| &nbsp;&nbsp;&nbsp;&nbsp; | Environment | Duration | Stats | Flaky | Retry |");
    expect(divider).toBe("| --- | --- | --- | --- | --- | --- |");
    expect(rows.map((row) => row.split(" | ").slice(4))).toEqual([
      ["1", "2 |"],
      ["1", "2 |"],
    ]);
  });

  it("omits New from the filtered table when only the aggregate table has comparison history", () => {
    const stats = { total: 1, passed: 1, failed: 0, broken: 0, skipped: 0, unknown: 0 };
    const report = { name: "Full report", stats, status: "passed" as const, duration: 10, newTests: ["test-b"] };
    const input = context({
      reports: [
        { ...report, hasComparisonHistory: true },
        { ...report, name: "Smoke report", filtered: true, hasComparisonHistory: false },
      ],
      totals: { ...context().totals, stats, flags: { new: 1, flaky: 0, retry: 0 } },
    });

    const [aggregate, filtered] = renderReportSummaryMarkdown(input).split("**Filtered Reports**");

    expect(aggregate).toContain("| Stats | New | Flaky | Retry |");
    expect(filtered).toContain("| Stats | Flaky | Retry |");
  });

  it("classifies TestOps links by pluginId, not by plugin display name", () => {
    const withPluginId = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Launch",
            plugin: "Anything",
            pluginId: "testops",
            remoteHref: "https://testops.example.org/launch/1",
            stats: { total: 1, passed: 1 },
            status: "passed",
            duration: 1,
          },
        ],
        totals: {
          stats: { total: 1, passed: 1, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 0, flaky: 0, retry: 0 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 1,
        },
      }),
    );
    const byDisplayNameOnly = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Launch",
            plugin: "TestOps",
            remoteHref: "https://testops.example.org/launch/1",
            stats: { total: 1, passed: 1 },
            status: "passed",
            duration: 1,
          },
        ],
        totals: {
          stats: { total: 1, passed: 1, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 0, flaky: 0, retry: 0 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 1,
        },
      }),
    );

    expect(withPluginId).toContain('**Allure TestOps:** <a href="https://testops.example.org/launch/1">Launch</a>');
    expect(withPluginId).not.toContain("**Reports:**");
    expect(byDisplayNameOnly).toContain('**Reports:** <a href="https://testops.example.org/launch/1">TestOps</a>');
    expect(byDisplayNameOnly).not.toContain("**Allure TestOps:**");
  });

  it("renders filtered reports as separate rows because their statistics may differ", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Allure report",
            plugin: "Awesome",
            remoteHref: "https://example.org/all",
            stats: { total: 10, passed: 10 },
            status: "passed",
            duration: 10,
          },
          {
            name: "Smoke report",
            plugin: "Awesome",
            remoteHref: "https://example.org/smoke",
            stats: { total: 2, passed: 1, failed: 1 },
            status: "failed",
            duration: 20,
            filtered: true,
            newTests: ["1"],
          },
        ],
        totals: {
          stats: { total: 10, passed: 10, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 1, flaky: 0, retry: 0 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 10,
        },
      }),
    );

    expect(markdown).toContain('**Reports:** <a href="https://example.org/all">Awesome</a>');
    expect(markdown).toContain("**Filtered Reports**");
    expect(markdown).toContain(
      `| <img src="https://allurecharts.qameta.workers.dev/pie?passed=1&failed=1&broken=0&skipped=0&unknown=0&size=32" width="28px" height="28px" />&nbsp;&nbsp;&nbsp;&nbsp; | Smoke report | 20ms | <img alt="Passed tests" src="https://allurecharts.qameta.workers.dev/dot?type=passed&size=8" width="8" height="8" />&#8288;&nbsp;1<br><img alt="Failed tests" src="https://allurecharts.qameta.workers.dev/dot?type=failed&size=8" width="8" height="8" />&#8288;&nbsp;1 | <a href="https://example.org/smoke?transition=new">1</a> | 0 | 0 |`,
    );
    expect(markdown).toContain('**Reports:** <a href="https://example.org/smoke">Awesome</a>');
  });

  it("can render flag counters as report filter links", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Awesome report",
            plugin: "Awesome",
            remoteHref: "https://example.org/awesome",
            stats: { total: 10, passed: 10 },
            status: "passed",
            duration: 10,
          },
          {
            name: "Smoke report",
            plugin: "Awesome",
            remoteHref: "https://example.org/smoke",
            stats: { total: 2, passed: 1, failed: 1 },
            status: "failed",
            duration: 20,
            filtered: true,
            newTests: ["1"],
            retryTests: ["2"],
          },
        ],
        totals: {
          stats: { total: 10, passed: 10, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 1, flaky: 1, retry: 1 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 10,
        },
      }),
      {
        getReportFilterHref: (filter, row) => {
          if (filter === "flaky") {
            return "javascript:alert(1)";
          }

          const href = row.kind === "report" ? row.report?.remoteHref : "https://example.org/awesome";

          if (!href) {
            return undefined;
          }

          const url = new URL(href);

          if (filter === "new") {
            url.searchParams.set("transition", "new");
          } else {
            url.searchParams.set(filter, "true");
          }

          return url.toString();
        },
      },
    );

    expect(markdown).toContain('<a href="https://example.org/awesome?transition=new">1</a>');
    expect(markdown).toContain('<a href="https://example.org/awesome?retry=true">1</a>');
    expect(markdown).toContain('<a href="https://example.org/smoke?transition=new">1</a>');
    expect(markdown).toContain('<a href="https://example.org/smoke?retry=true">1</a>');
    expect(markdown).toContain(" | 1 | ");
    expect(markdown).not.toContain("javascript:alert");
  });

  it("uses the Awesome report href for default flag counter links", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Classic report",
            plugin: "Classic",
            remoteHref: "https://example.org/classic",
            stats: { total: 10, passed: 10 },
            status: "passed",
            duration: 10,
          },
          {
            name: "Awesome report",
            pluginId: "awesome",
            plugin: "Awesome",
            remoteHref: "https://example.org/awesome?view=compact#results",
            stats: { total: 10, passed: 10 },
            status: "passed",
            duration: 10,
          },
          {
            name: "Smoke report",
            plugin: "Awesome",
            remoteHref: "https://example.org/smoke",
            stats: { total: 2, passed: 1, failed: 1 },
            status: "failed",
            duration: 20,
            filtered: true,
            newTests: ["1"],
            retryTests: ["2"],
          },
        ],
        totals: {
          stats: { total: 10, passed: 10, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 1, flaky: 0, retry: 1 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 10,
        },
      }),
    );

    expect(markdown).toContain('<a href="https://example.org/awesome?view=compact&amp;transition=new#results">1</a>');
    expect(markdown).toContain('<a href="https://example.org/awesome?view=compact&amp;retry=true#results">1</a>');
    expect(markdown).toContain('<a href="https://example.org/smoke?transition=new">1</a>');
    expect(markdown).toContain('<a href="https://example.org/smoke?retry=true">1</a>');
    expect(markdown).not.toContain("https://example.org/classic?transition=new");
  });

  it("keeps flag counters as text when there is no known filterable report", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "Classic report",
            plugin: "Classic",
            remoteHref: "https://example.org/classic",
            stats: { total: 10, passed: 10 },
            status: "passed",
            duration: 10,
          },
        ],
        totals: {
          stats: { total: 10, passed: 10, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 1, flaky: 0, retry: 1 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 10,
        },
      }),
    );

    expect(markdown).toContain(" | 1 | 0 | 1 |");
    expect(markdown).not.toContain("https://example.org/classic?transition=new");
    expect(markdown).not.toContain("https://example.org/classic?retry=true");
  });

  it("does not render a pie chart for empty statistics", () => {
    const markdown = renderReportSummaryMarkdown(context());

    expect(markdown).not.toContain("https://allurecharts.qameta.workers.dev/pie");
  });

  it("escapes untrusted markdown and html while keeping safe links clickable", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          {
            name: "unsafe",
            plugin: "A | <script>",
            remoteHref: "javascript:alert(1)",
            stats: { total: 1, passed: 1 },
            status: "passed",
            duration: 1,
          },
        ],
        totals: {
          stats: { total: 1, passed: 1, failed: 0, broken: 0, skipped: 0, unknown: 0 },
          flags: { new: 0, flaky: 0, retry: 0 },
          resolutions: { issues: 0, muted: 0, accepted: 0 },
          duration: 1,
        },
        environments: [
          {
            name: "Ubuntu | <script>",
            stats: { total: 1, passed: 1, failed: 0, broken: 0, skipped: 0, unknown: 0 },
            flags: { new: 0, flaky: 0, retry: 0 },
            duration: 1,
          },
        ],
        artifacts: [{ name: "a | b", path: "<path>" }],
      }),
    );

    expect(markdown).toContain("Ubuntu &#124; &lt;script&gt;");
    expect(markdown).toContain("**Reports:** A | &lt;script&gt;");
    expect(markdown).not.toContain("javascript:alert");
    expect(markdown).toContain("- <code>a | b</code> &mdash; <code>&lt;path&gt;</code>");
  });
});

describe("publication warnings", () => {
  const report = (name: string, published?: boolean) => ({
    name,
    published,
    stats: { total: 1, passed: 1 },
    status: "passed" as const,
    duration: 1,
  });

  it("lists only unpublished reports after statistics and keeps successful links", () => {
    const markdown = renderReportSummaryMarkdown(
      context({
        reports: [
          { ...report("Awesome", true), remoteHref: "https://example.org/report" },
          report("Dashboard", false),
          report("Local"),
        ],
      }),
    );
    expect(markdown).toContain('href="https://example.org/report"');
    expect(markdown).toContain("**⚠ Expected reports were not published**");
    expect(markdown).toContain("- <code>Dashboard</code>");
    expect(markdown).not.toContain("- <code>Awesome</code>");
    expect(markdown).not.toContain("- <code>Local</code>");
    expect(markdown).not.toContain('href="Dashboard');
    expect(markdown.indexOf("Expected reports")).toBeGreaterThan(markdown.indexOf("All tests"));
  });

  it("warns when all reports are unpublished, including filtered reports, and escapes their names", () => {
    const markdown = renderReportSummaryMarkdown(
      context({ reports: [report("<Dashboard>", false), { ...report("Filtered", false), filtered: true }] }),
    );
    expect(markdown).toContain("- <code>&lt;Dashboard&gt;</code>");
    expect(markdown).toContain("- <code>Filtered</code>");
  });

  it("does not change legacy output when publication succeeds or was not requested", () => {
    const legacy = renderReportSummaryMarkdown(context({ reports: [report("Awesome")] }));
    expect(renderReportSummaryMarkdown(context({ reports: [report("Awesome", true)] }))).toBe(legacy);
    expect(renderReportSummaryMarkdown(context())).not.toContain("Expected reports");
  });
});
