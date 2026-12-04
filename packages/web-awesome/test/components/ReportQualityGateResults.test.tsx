import { signal } from "@preact/signals";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/preact";
import { epic, feature, label, story } from "allure-js-commons";
import type { ComponentChildren, ComponentProps } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const navigateToTestResult = vi.fn();

beforeEach(async () => {
  await epic("coverage");
  await feature("ui-components");
  await story("ReportQualityGateResults");
  await label("coverage", "ui-components");
});

const setupQualityGateComponent = async (
  testResults: string[],
  extraResults: Record<string, unknown>[] = [],
  precedingResults: Record<string, unknown>[] = [],
) => {
  vi.resetModules();
  localStorage.clear();
  navigateToTestResult.mockClear();

  const currentEnvironment = signal("");
  const qualityGateStore = signal({
    loading: false,
    error: undefined,
    data: {
      default: [
        ...precedingResults,
        {
          status: "failed",
          key: "maxFailures",
          source: { type: "rule" },
          details: { expected: 0, actual: testResults.length, message: "Too many failures", testResults },
          testResultsTree:
            testResults.length > 0
              ? {
                  root: {
                    nodeId: "root",
                    leaves: testResults,
                  },
                  groupsById: {},
                  leavesById: {
                    "test-result-1": {
                      id: "test-result-1",
                      nodeId: "test-result-1",
                      name: "Failed checkout",
                      status: "failed",
                      groupOrder: 1,
                    },
                    "test-result-2": {
                      id: "test-result-2",
                      nodeId: "test-result-2",
                      name: "Failed refund",
                      status: "failed",
                      groupOrder: 2,
                    },
                  },
                }
              : undefined,
        },
        ...extraResults,
      ],
    },
  });

  vi.doMock("@allurereport/web-components/core", () => {
    const Tree = ({
      tree,
      name,
      navigateTo,
      toggleTree,
      isGroupOpened,
    }: {
      tree: any;
      name?: string;
      navigateTo: (id: string) => void;
      toggleTree: (id: string) => void;
      isGroupOpened?: (id: string) => boolean;
    }) => {
      const isOpened = isGroupOpened?.(tree.nodeId) ?? true;

      return (
        <div data-testid="related-test-results-tree">
          {name && (
            <button type="button" onClick={() => toggleTree(tree.nodeId)}>
              {name}
            </button>
          )}
          {isOpened &&
            tree.leaves.map((leaf: any) => (
              <button type="button" key={leaf.nodeId} onClick={() => navigateTo(leaf.nodeId)}>
                {leaf.name}
              </button>
            ))}
        </div>
      );
    };

    return {
      ArrowButton: ({ isOpened: _isOpened, ...props }: ComponentProps<"button"> & { isOpened: boolean }) => (
        <button {...props} />
      ),
      Loadable: ({
        source,
        renderData,
      }: {
        source: { value: { data: unknown } };
        renderData: (data: any) => unknown;
      }) => renderData(source.value.data),
      SvgIcon: ({ id, ...props }: { id?: string; [key: string]: unknown }) => <span data-icon={id} {...props} />,
      Text: ({
        tag: Tag = "span",
        children,
        size: _size,
        type: _type,
        bold: _bold,
        ...props
      }: {
        tag?: "p" | "span";
        children: ComponentChildren;
        size?: string;
        type?: string;
        bold?: boolean;
        [key: string]: unknown;
      }) => <Tag {...props}>{children}</Tag>,
      Tree,
      allureIcons: { solidXCircle: "solid-x-circle", solidCheckCircle: "solid-check-circle" },
    };
  });
  vi.doMock("@/components/MetadataButton", () => ({
    MetadataButton: () => <div />,
  }));
  vi.doMock("@/components/TestResult/TrError", () => ({
    TrError: ({ message, status, title }: { message: string; status?: string; title?: string }) => (
      <div data-testid="tr-error" data-status={status}>
        {title ? <span data-testid="tr-error-title">{title}</span> : null}
        {message}
      </div>
    ),
  }));
  vi.doMock("@/stores", () => ({
    useI18n: (namespace: string) => ({
      t: (key: string, options?: { count?: number }) =>
        namespace === "ui" && key === "relatedTestResults" ? `Related test results (${options?.count})` : key,
    }),
  }));
  vi.doMock("@/stores/env", () => ({
    currentEnvironment,
    environmentNameById: (environmentId: string) => environmentId,
  }));
  vi.doMock("@/stores/qualityGate", () => ({ qualityGateStore }));
  vi.doMock("@/stores/router", () => ({ navigateToTestResult }));
  vi.doMock("@/stores/testResult", () => ({ currentTrId: signal(undefined) }));
};

describe("components > Report quality gate results", () => {
  afterEach(() => {
    cleanup();
  });

  it("should hide related tests with the gate and preserve their expansion when reopened", async () => {
    await setupQualityGateComponent(["test-result-1", "test-result-2"]);
    const { ReportQualityGateResults } = await import("@/components/ReportQualityGateResults");

    render(<ReportQualityGateResults />);

    const relatedTests = screen.getByRole("button", { name: "Related test results (2)" });
    const gate = screen.getByRole("button", { name: /maxFailures/ });
    expect(screen.queryByRole("button", { name: "Failed checkout" })).not.toBeInTheDocument();
    fireEvent.click(relatedTests);
    expect(screen.getByRole("button", { name: "Failed checkout" })).toBeVisible();
    fireEvent.click(gate);
    expect(screen.queryByText("Too many failures")).not.toBeInTheDocument();
    expect(relatedTests).not.toBeVisible();
    expect(screen.queryByRole("button", { name: "Failed refund" })).not.toBeInTheDocument();

    fireEvent.click(gate);
    expect(screen.getByText("Too many failures")).toBeVisible();
    expect(relatedTests).toBeVisible();
    expect(screen.getByRole("button", { name: "Failed refund" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Failed checkout" }));
    expect(navigateToTestResult).toHaveBeenCalledWith({ testResultId: "test-result-1" });

    fireEvent.click(relatedTests);
    expect(screen.getByText("Too many failures")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Failed checkout" })).not.toBeInTheDocument();
  }, 15000);

  it("should start failed gates open and passed gates collapsed and allow toggling each independently", async () => {
    await setupQualityGateComponent(
      [],
      [
        {
          status: "passed",
          key: "minTestsCount",
          source: { type: "rule" },
          details: { expected: 1, actual: 2, message: "Enough tests have been run", testResults: [] },
        },
      ],
    );
    const { ReportQualityGateResults } = await import("@/components/ReportQualityGateResults");

    render(<ReportQualityGateResults />);

    const results = screen.getAllByTestId("quality-gate-result");

    expect(results).toHaveLength(2);
    expect(results[0]).toHaveAttribute("data-success", "false");
    expect(results[1]).toHaveAttribute("data-success", "true");
    expect(screen.getByTestId("quality-gate-result-failed-icon")).toBeInTheDocument();
    expect(screen.getByTestId("quality-gate-result-passed-icon")).toBeInTheDocument();
    const failed = screen.getByRole("button", { name: /maxFailures/ });
    const passed = screen.getByRole("button", { name: /minTestsCount/ });
    expect(failed).toHaveAttribute("aria-expanded", "true");
    expect(passed).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Too many failures")).toBeInTheDocument();
    expect(screen.queryByText("Enough tests have been run")).not.toBeInTheDocument();

    fireEvent.click(passed);
    expect(passed).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(failed);
    expect(failed).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Too many failures")).not.toBeInTheDocument();
    expect(screen.getByText("Enough tests have been run")).toBeInTheDocument();
    expect(screen.getByTestId("tr-error-title")).toHaveTextContent("success");
  }, 15000);

  it("should list failed rules before the passed ones", async () => {
    await setupQualityGateComponent(
      [],
      [],
      [
        {
          status: "passed",
          key: "minTestsCount",
          source: { type: "rule" },
          details: { expected: 1, actual: 2, message: "Enough tests have been run", testResults: [] },
        },
      ],
    );
    const { ReportQualityGateResults } = await import("@/components/ReportQualityGateResults");

    render(<ReportQualityGateResults />);

    const results = screen.getAllByTestId("quality-gate-result");

    expect(results).toHaveLength(2);
    expect(results[0]).toHaveAttribute("data-success", "false");
    expect(results[0].querySelector("[data-testid='quality-gate-result-rule']")).toHaveTextContent("maxFailures");
    expect(results[1]).toHaveAttribute("data-success", "true");
    expect(results[1].querySelector("[data-testid='quality-gate-result-rule']")).toHaveTextContent("minTestsCount");
  }, 15000);

  it("should render repeated results with the same source and key", async () => {
    await setupQualityGateComponent(
      [],
      [
        {
          status: "failed",
          key: "maxFailures",
          source: { type: "rule" },
          details: { message: "Second evaluation failed" },
        },
      ],
    );
    const { ReportQualityGateResults } = await import("@/components/ReportQualityGateResults");

    render(<ReportQualityGateResults />);

    expect(screen.getAllByTestId("quality-gate-result")).toHaveLength(2);
    expect(screen.getByText("Too many failures")).toBeInTheDocument();
    expect(screen.getByText("Second evaluation failed")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /maxFailures/ })[0]);
    expect(screen.queryByText("Too many failures")).not.toBeInTheDocument();
    expect(screen.getByText("Second evaluation failed")).toBeInTheDocument();
  }, 15000);

  it("should show gates without messages or related tests as static rows and keep their command visible", async () => {
    await setupQualityGateComponent(
      [],
      [
        {
          status: "failed",
          key: "lint",
          source: { type: "command", command: "npm run lint" },
          details: { stdout: "\n", stderr: "" },
        },
        { status: "passed", key: "acknowledged", source: { type: "manual" } },
      ],
    );
    const { ReportQualityGateResults } = await import("@/components/ReportQualityGateResults");

    render(<ReportQualityGateResults />);

    const commandResult = within(screen.getByText("lint").closest("li")!);
    expect(commandResult.getByText("npm run lint")).toBeVisible();
    expect(commandResult.queryByTestId("tr-error")).not.toBeInTheDocument();
    expect(commandResult.queryByRole("button")).not.toBeInTheDocument();

    const manual = screen.getByText("acknowledged").closest("li")!;
    expect(within(manual).queryByRole("button")).not.toBeInTheDocument();
  }, 15000);

  it("should not render related test results section when ids are absent", async () => {
    await setupQualityGateComponent([]);
    const { ReportQualityGateResults } = await import("@/components/ReportQualityGateResults");

    render(<ReportQualityGateResults />);

    expect(screen.queryByTestId("quality-gate-result-test-results-title")).not.toBeInTheDocument();
  }, 15000);
});
