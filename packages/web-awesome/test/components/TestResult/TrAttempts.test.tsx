import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import type { ReportTestResult } from "types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation(() => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
});

import { TrAttemptBar } from "@/components/TestResult/TrAttemptBar";
import { TrRetriesView } from "@/components/TestResult/TrRetriesView";
import { waitForI18next } from "@/stores/locale";
import { testResultStore } from "@/stores/testResults";

const attempts = [
  { id: "final", status: "passed" },
  { id: "second", status: "broken" },
  { id: "first", status: "failed" },
] as const;

const attemptResult = (attempt: number) => {
  const current = attempts[attempts.length - attempt];

  return {
    ...current,
    attempt,
    isRetry: attempt !== attempts.length,
    retries: attempts.filter(({ id }) => id !== current.id),
  } as unknown as ReportTestResult;
};

const exclude = (testResult: ReportTestResult, id: string): ReportTestResult => ({
  ...testResult,
  retries: testResult.retries?.map((retry) => (retry.id === id ? { ...retry, excluded: true } : retry)),
});

const setHash = (hash: string) => {
  window.history.pushState(null, "", `#${hash}`);
  window.dispatchEvent(new Event("pushState"));
};

const open = (attempt: number, tab = "") => {
  const testResult = attemptResult(attempt);

  testResultStore.value = { loading: false, error: undefined, data: { [testResult.id]: testResult } };
  setHash(`${testResult.id}${tab && `/${tab}`}`);

  return testResult;
};

beforeEach(async () => {
  await waitForI18next;
});

afterEach(() => {
  cleanup();
  testResultStore.value = { loading: true, error: undefined, data: undefined };
});

describe("components > TestResult > TrAttemptBar", () => {
  it("should name the attempt and lead to the final result on the same tab", () => {
    render(<TrAttemptBar testResult={open(1, "attachments")} />);

    expect(screen.getByTestId("test-result-attempt")).toHaveTextContent("Attempt 1 of 3");
    expect(screen.getByTestId("test-result-attempt-final")).toHaveTextContent("Final result: Passed");

    fireEvent.click(screen.getByTestId("test-result-attempt-final"));

    expect(window.location.hash).toBe("#final/attachments");
  });

  it.each([
    ["failed", "Failed"],
    ["broken", "Broken"],
    ["skipped", "Skipped"],
    ["unknown", "Unknown"],
  ] as const)("should name the final result when it is %s", (status, label) => {
    const testResult = open(1);
    const [final, ...earlier] = testResult.retries!;

    render(<TrAttemptBar testResult={{ ...testResult, retries: [{ ...final, status }, ...earlier] }} />);

    expect(screen.getByTestId("test-result-attempt-final")).toHaveTextContent(`Final result: ${label}`);
  });

  it("should step through the attempts in order", () => {
    render(<TrAttemptBar testResult={open(2)} />);

    fireEvent.click(screen.getByTestId("test-result-attempt-prev"));
    expect(window.location.hash).toBe("#first");

    fireEvent.click(screen.getByTestId("test-result-attempt-next"));
    expect(window.location.hash).toBe("#final");
  });

  it("should lead back to the earlier attempts from the final result", () => {
    render(<TrAttemptBar testResult={open(3)} />);

    expect(screen.getByTestId("test-result-attempt")).toHaveTextContent("Attempt 3 of 3 · final");
    expect(screen.queryByTestId("test-result-attempt-final")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("test-result-attempt-next"));
    expect(window.location.hash).toBe("#final");

    fireEvent.click(screen.getByTestId("test-result-attempt-prev"));
    expect(window.location.hash).toBe("#second");
  });

  it("should have no previous attempt on the first one", () => {
    render(<TrAttemptBar testResult={open(1)} />);

    fireEvent.click(screen.getByTestId("test-result-attempt-prev"));
    expect(window.location.hash).toBe("#first");
  });

  it("should skip the attempts left out of the report", () => {
    render(<TrAttemptBar testResult={exclude(open(3), "second")} />);

    fireEvent.click(screen.getByTestId("test-result-attempt-prev"));
    expect(window.location.hash).toBe("#first");
  });

  it("should not lead to a final result left out of the report", () => {
    render(<TrAttemptBar testResult={exclude(open(2), "final")} />);

    expect(screen.getByTestId("test-result-attempt")).toHaveTextContent("Attempt 2 of 3");
    expect(screen.getByTestId("test-result-attempt-final")).toHaveTextContent("Final result: Passed");
    expect(screen.getByTestId("test-result-attempt-next")).toBeDisabled();

    fireEvent.click(screen.getByTestId("test-result-attempt-final"));
    expect(window.location.hash).toBe("#second");
  });

  it("should not be shown for a test without retries", () => {
    render(<TrAttemptBar testResult={{ ...open(3), attempt: undefined, retries: [] }} />);

    expect(screen.queryByTestId("test-result-attempt-bar")).not.toBeInTheDocument();
  });
});

describe("components > TestResult > TrRetriesView", () => {
  it.each([1, 2, 3])("should list every attempt with stable numbers when attempt %i is open", (attempt) => {
    render(<TrRetriesView testResult={open(attempt)} />);

    expect(screen.getAllByTestId("test-result-retries-item-text").map((item) => item.textContent)).toEqual([
      "Attempt 3",
      "Attempt 2",
      "Attempt 1",
    ]);

    const rows = screen.getAllByTestId("test-result-retries-item");
    const current = attempts.length - attempt;

    expect(rows[0]).toHaveTextContent("final");
    expect(rows.map((row) => row.getAttribute("aria-current"))).toEqual(
      attempts.map((_, index) => (index === current ? "true" : null)),
    );
    expect(screen.getAllByTestId("test-result-retries-item-open-button")).toHaveLength(2);
  });

  it("should list an attempt left out of the report without the open button", () => {
    render(<TrRetriesView testResult={exclude(open(3), "second")} />);

    expect(screen.getAllByTestId("test-result-retries-item")).toHaveLength(3);
    expect(screen.getAllByTestId("test-result-retries-item-open-button")).toHaveLength(1);
  });

  it("should open another attempt on its overview", () => {
    render(<TrRetriesView testResult={open(1, "retries")} />);

    fireEvent.click(screen.getAllByTestId("test-result-retries-item-open-button")[0]);

    expect(window.location.hash).toBe("#final");
  });
});
