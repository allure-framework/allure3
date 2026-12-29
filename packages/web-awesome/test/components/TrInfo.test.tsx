import { act, cleanup, fireEvent, render, screen } from "@testing-library/preact";
import type { ComponentChildren } from "preact";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { TrInfo } from "@/components/TestResult/TrInfo";
import { formatTimeRange } from "@/utils/time";

vi.mock("@allurereport/web-components/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@allurereport/web-components/core")>();

  return {
    ...actual,
    Counter: ({ count }: { count: number }) => <span>{count}</span>,
    Heading: ({ children, tag: Tag = "h1", ...rest }: { children?: ComponentChildren; tag?: any }) => (
      <Tag {...rest}>{children}</Tag>
    ),
    Loadable: () => null,
    SvgIcon: ({ id, ...rest }: { id: string }) => <span data-icon-id={id} {...rest} />,
    Text: ({ children, tag: Tag = "div", ...rest }: { children?: ComponentChildren; tag?: any }) => (
      <Tag {...rest}>{children}</Tag>
    ),
    allureIcons: {
      lineArrowsSwitchVertical1: "lineArrowsSwitchVertical1",
    },
  };
});

vi.mock("@/components/TestResult/TrNavigation", () => ({
  TrNavigation: () => <div data-testid="test-result-navigation" />,
}));

vi.mock("@/components/TestResult/TrPrevStatuses", () => ({
  TrPrevStatuses: () => <div data-testid="test-result-prev-statuses" />,
}));

vi.mock("@/components/TestResult/TrSeverity", () => ({
  TrSeverity: ({ severity }: { severity: string }) => <div>{severity}</div>,
}));

vi.mock("@/components/TestResult/TrStatus", () => ({
  TrStatus: ({ status }: { status: string }) => <div>{status}</div>,
}));

vi.mock("@/components/TestResult/TrTabs", () => ({
  TrTab: ({ children, id }: { children?: ComponentChildren; id: string }) => (
    <button data-testid={`test-result-tab-${id}`}>{children}</button>
  ),
  TrTabsList: ({ children }: { children?: ComponentChildren }) => <div>{children}</div>,
}));

vi.mock("@/stores/locale", () => ({
  currentLocale: { value: "en" },
  currentLocaleIso: { value: "en-US" },
  useI18n: () => ({
    t: (key: string) => key,
  }),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const hoverDuration = async (duration: HTMLElement) => {
  vi.useFakeTimers();
  const tooltipWrapper = duration.parentElement!.parentElement!;

  fireEvent.mouseEnter(tooltipWrapper);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
};

const tooltipText = () => document.querySelector(".tooltip-content")?.textContent ?? null;

const testResult = {
  id: "tr",
  name: "changes status across retries",
  status: "passed",
  duration: 1,
  labels: [],
  history: [],
  retries: [],
  attachments: [],
  testCase: {
    id: "tc",
  },
};

describe("components > TrInfo", () => {
  it("renders retry status change as a test result mark", async () => {
    render(<TrInfo testResult={{ ...testResult, retriesStatusChange: true } as any} />);

    const mark = screen.getByTestId("test-result-retries-status-change");

    expect(mark).toHaveTextContent("retriesStatusChange");

    await hoverDuration(mark as HTMLElement);

    expect(tooltipText()).toBe("description.retriesStatusChange");
  });

  it("does not render retry status change mark when status is stable across retries", () => {
    render(<TrInfo testResult={{ ...testResult, retriesStatusChange: false } as any} />);

    expect(screen.queryByTestId("test-result-retries-status-change")).toBeNull();
  });

  it("does not render retry status change mark on an earlier attempt", () => {
    render(<TrInfo testResult={{ ...testResult, retriesStatusChange: true, isRetry: true } as any} />);

    expect(screen.queryByTestId("test-result-retries-status-change")).toBeNull();
  });

  it("shows start and stop timestamps when hovering the test duration", async () => {
    const start = 1779887536194;
    const stop = 1779887537802;

    render(<TrInfo testResult={{ ...testResult, start, stop, duration: stop - start } as any} />);

    const duration = screen.getByText("1s 608ms") as HTMLElement;

    await hoverDuration(duration);

    expect(tooltipText()).toBe(formatTimeRange(start, stop));
    expect(tooltipText()?.split("\n")).toHaveLength(2);
  });

  it("does not show a duration tooltip when the test has no timestamps", async () => {
    render(<TrInfo testResult={{ ...testResult, duration: 1608 } as any} />);

    const duration = screen.getByText("1s 608ms") as HTMLElement;

    await hoverDuration(duration);

    expect(tooltipText()).toBeNull();
  });

  it("falls back to the valid timestamp when the other is outside the valid Date range", async () => {
    const start = 1779887536194;
    const invalid = 1779887537802000000;

    render(<TrInfo testResult={{ ...testResult, start, stop: invalid, duration: 1608 } as any} />);

    const duration = screen.getByText("1s 608ms") as HTMLElement;

    await hoverDuration(duration);

    expect(tooltipText()).toBe(formatTimeRange(start, undefined));
  });

  it("does not show a duration tooltip when both timestamps are outside the valid Date range", async () => {
    const invalid = 1779887537802000000;

    render(<TrInfo testResult={{ ...testResult, start: invalid, stop: invalid, duration: 1608 } as any} />);

    const duration = screen.getByText("1s 608ms") as HTMLElement;

    await hoverDuration(duration);

    expect(tooltipText()).toBeNull();
  });
});
