import { getReportOptions } from "@allurereport/web-commons";
import { render, screen } from "@testing-library/preact";
import type { ComponentChildren } from "preact";
import { type Mock, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ReportHeader } from "@/components/ReportHeader";

vi.mock("@allurereport/web-commons", async (importOriginal) => ({
  ...(await importOriginal()),
  getReportOptions: vi.fn(),
}));

vi.mock("@allurereport/web-components/core", () => ({
  Heading: (props: { children: string }) => <h2>{props.children}</h2>,
  Loadable: (props: { renderData: (data: unknown) => unknown }) => props.renderData({}),
  Text: (props: { "children": ComponentChildren; "data-testid"?: string }) => (
    <span data-testid={props["data-testid"]}>{props.children}</span>
  ),
  TooltipWrapper: (props: { children: ComponentChildren }) => props.children,
}));

vi.mock("@/components/ReportHeader/GitInfo", () => ({
  GitInfo: () => <div data-testid="git-info" />,
}));

vi.mock("@/components/ReportHeader/ReportHeaderLogo", () => ({
  ReportHeaderLogo: () => <div data-testid="report-logo" />,
}));

vi.mock("@/components/ReportHeader/ReportHeaderPie", () => ({
  ReportHeaderPie: () => <div data-testid="report-pie" />,
}));

vi.mock("@/components/TestResult/TrStatus", () => ({
  TrStatus: () => <div data-testid="tr-status" />,
}));

vi.mock("@/stores", () => ({
  useI18n: () => ({
    t: (key: string, params: Record<string, unknown>) => `${key}: ${params.formattedCreatedAt}`,
  }),
}));

const { currentEnvironment } = vi.hoisted(() => ({ currentEnvironment: { value: "" } }));

vi.mock("@/stores/env", () => ({ currentEnvironment }));

vi.mock("@/utils/time", () => ({
  timestampToDate: (value: number, options?: Intl.DateTimeFormatOptions) =>
    value === 1779887537802000000 ? undefined : `${options?.month === "long" ? "long" : "default"}:${value}`,
}));

beforeEach(() => {
  vi.clearAllMocks();
  currentEnvironment.value = "";
});

describe("components > ReportHeader", () => {
  it("should render launch start time and duration when run summary is available", () => {
    (getReportOptions as Mock).mockReturnValue({
      reportName: "Wrike report",
      createdAt: 42,
      runSummary: {
        start: 1000,
        stop: 2500,
        duration: 1500,
      },
    });

    render(<ReportHeader />);

    expect(screen.getByTestId("report-data")).toHaveTextContent("long:1000");
    expect(screen.getByTestId("report-data").nextElementSibling).toBe(screen.getByTestId("git-info"));
    expect(screen.getByTestId("report-data")).not.toHaveTextContent("long:2500");
    expect(screen.getByTestId("report-data")).not.toHaveTextContent("long:42");
  });

  it("should fall back to generated time when run summary is missing", () => {
    (getReportOptions as Mock).mockReturnValue({
      reportName: "Wrike report",
      createdAt: 10,
    });

    render(<ReportHeader />);

    expect(screen.getByTestId("report-data")).toHaveTextContent("long:10");
  });

  it("should render the selected environment's launch start time instead of the report-wide one", () => {
    (getReportOptions as Mock).mockReturnValue({
      reportName: "Wrike report",
      createdAt: 42,
      runSummary: { start: 1000, stop: 12_500, duration: 11_500 },
      runSummaryByEnv: {
        staging: { start: 1000, stop: 3000, duration: 2000 },
        prod: { start: 10_000, stop: 12_500, duration: 2500 },
      },
    });
    currentEnvironment.value = "prod";

    render(<ReportHeader />);

    // "long:1000" (the report-wide start) is not a substring of the rendered "long:10000".
    expect(screen.getByTestId("report-data")).toHaveTextContent("long:10000");
  });

  it("should fall back to generated time when the run start is outside the valid Date range", () => {
    (getReportOptions as Mock).mockReturnValue({
      reportName: "Wrike report",
      createdAt: 42,
      runSummary: {
        start: 1779887537802000000,
        stop: 1779887537802000000,
        duration: 0,
      },
    });

    render(<ReportHeader />);

    expect(screen.getByTestId("report-data")).toHaveTextContent("long:42");
    expect(screen.getByTestId("report-data")).not.toHaveTextContent("undefined");
  });

  it("should fall back to generated time when the selected environment has no launch interval", () => {
    (getReportOptions as Mock).mockReturnValue({
      reportName: "Wrike report",
      createdAt: 42,
      runSummary: { start: 1000, stop: 12_500, duration: 11_500 },
      runSummaryByEnv: {
        staging: { start: 1000, stop: 3000, duration: 2000 },
      },
    });
    currentEnvironment.value = "prod";

    render(<ReportHeader />);

    expect(screen.getByTestId("report-data")).toHaveTextContent("long:42");
  });
});
