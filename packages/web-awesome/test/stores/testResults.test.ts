import { epic, feature, label, story } from "allure-js-commons";
import type { ReportTestResult } from "types";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchReportJsonDataMock } = vi.hoisted(() => ({
  fetchReportJsonDataMock: vi.fn(),
}));

vi.mock("@allurereport/web-commons", async () => {
  const actual = await vi.importActual<typeof import("@allurereport/web-commons")>("@allurereport/web-commons");

  return {
    ...actual,
    fetchReportJsonData: fetchReportJsonDataMock,
  };
});

import { navigateToPlainTestResult, navigateToResultsRoot } from "@/stores/router";
import { fetchTestResult, fetchTestResultNav, testResultNavStore, testResultStore } from "@/stores/testResults";

const testResult = (id: string) =>
  ({
    id,
    name: `Test ${id}`,
    fullName: `Test ${id}`,
    status: "passed",
    labels: [],
    links: [],
    parameters: [],
    steps: [],
    fixtures: [],
    retries: [],
  }) as unknown as ReportTestResult;

beforeEach(async () => {
  await epic("coverage");
  await feature("ui-state");
  await story("testResults");
  await label("coverage", "ui-state");

  fetchReportJsonDataMock.mockReset();
  testResultStore.value = {
    loading: true,
    error: undefined,
    data: undefined,
  };
});

describe("fetchTestResult", () => {
  it("keeps cached result visible while force-refreshing it", async () => {
    testResultStore.value = {
      loading: false,
      error: undefined,
      data: {
        "tr-1": testResult("old"),
      },
    };
    fetchReportJsonDataMock.mockResolvedValue(testResult("new"));

    const promise = fetchTestResult("tr-1", { force: true });

    expect(testResultStore.value.loading).toBe(false);

    await promise;

    expect(fetchReportJsonDataMock).toHaveBeenCalledWith("data/test-results/tr-1.json", { bustCache: true });
    expect(testResultStore.value.loading).toBe(false);
    expect(testResultStore.value.data?.["tr-1"].id).toBe("new");
  });

  it("keeps the refreshed result when the initial request fails late", async () => {
    const old = Promise.withResolvers<ReportTestResult>();

    fetchReportJsonDataMock.mockReturnValueOnce(old.promise).mockResolvedValueOnce(testResult("new"));

    const pending = fetchTestResult("tr-1");

    await fetchTestResult("tr-1", { force: true });
    old.reject(new Error("not found"));
    await pending;

    expect(testResultStore.value.error).toBeUndefined();
    expect(testResultStore.value.data?.["tr-1"].id).toBe("new");
  });

  it("does not show a late error over a different open result", async ({ onTestFinished }) => {
    const old = Promise.withResolvers<ReportTestResult>();

    onTestFinished(() => navigateToResultsRoot());
    fetchReportJsonDataMock.mockReturnValueOnce(old.promise).mockResolvedValueOnce(testResult("new"));
    navigateToPlainTestResult({ testResultId: "old" });

    const pending = fetchTestResult("old", { force: true });

    navigateToPlainTestResult({ testResultId: "new" });
    await fetchTestResult("new");
    old.reject(new Error("not found"));
    await pending;

    expect(testResultStore.value.error).toBeUndefined();
    expect(testResultStore.value.data?.new.id).toBe("new");
  });

  it("keeps results loaded in parallel for different environments", async () => {
    const first = Promise.withResolvers<ReportTestResult>();

    fetchReportJsonDataMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(testResult("second"));

    const pending = fetchTestResult("first");

    await fetchTestResult("second");
    first.resolve(testResult("first"));
    await pending;

    expect(testResultStore.value.data).toEqual({ first: testResult("first"), second: testResult("second") });
  });
});

it("keeps navigation for the updated report when the empty list arrives late", async () => {
  const old = Promise.withResolvers<string[]>();

  fetchReportJsonDataMock.mockReturnValueOnce(old.promise).mockResolvedValueOnce(["tr-1"]);

  const pending = fetchTestResultNav();

  await fetchTestResultNav();
  old.resolve([]);
  await pending;

  expect(testResultNavStore.value.data).toEqual(["tr-1"]);
});

it("does not navigate across environments while the new list is pending or unavailable", async () => {
  fetchReportJsonDataMock.mockResolvedValueOnce(["tr-1", "tr-2"]);
  await fetchTestResultNav();

  const selected = Promise.withResolvers<string[]>();
  fetchReportJsonDataMock.mockReturnValueOnce(selected.promise);
  const pending = fetchTestResultNav("firefox");
  const whilePending = testResultNavStore.value.data;
  selected.reject(new Error("Navigation unavailable"));
  await pending;

  expect(whilePending).toBeUndefined();
  expect(testResultNavStore.value.error).toBe("Navigation unavailable");
  expect(testResultNavStore.value.data).toBeUndefined();
});

it("keeps the previous navigation on a failed refresh of the same environment", async () => {
  fetchReportJsonDataMock.mockResolvedValueOnce(["tr-1"]).mockRejectedValueOnce(new Error("Navigation unavailable"));
  await fetchTestResultNav("chrome");
  await fetchTestResultNav("chrome");

  expect(testResultNavStore.value.data).toEqual(["tr-1"]);
});
