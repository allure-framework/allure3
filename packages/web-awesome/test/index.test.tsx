import { act, screen, waitFor } from "@testing-library/preact";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

beforeEach(async () => {
  await epic("coverage");
  await feature("ui-components");
  await story("App");
  await label("coverage", "ui-components");
});

const {
  ensureReportDataReadyMock,
  fetchReportJsonDataMock,
  fetchReportStatsMock,
  fetchEnvStatsMock,
  getLocaleMock,
  fetchPieChartDataMock,
  fetchCategoriesDataMock,
  fetchEnvironmentsMock,
  fetchEnvInfoMock,
  fetchGlobalsMock,
  fetchMetricsDataMock,
  fetchQualityGateResultsMock,
  fetchResolutionCategoriesDataMock,
  fetchEnvTreesDataMock,
  fetchTestResultMock,
  fetchNavJsonMock,
  fetchTreeFiltersDataMock,
  migrateFilterParamMock,
} = vi.hoisted(() => ({
  ensureReportDataReadyMock: vi.fn(),
  fetchReportJsonDataMock: vi.fn().mockResolvedValue({ reportUuid: "report-1", sections: ["metrics"] }),
  fetchReportStatsMock: vi.fn(),
  fetchEnvStatsMock: vi.fn(),
  getLocaleMock: vi.fn(),
  fetchPieChartDataMock: vi.fn(),
  fetchCategoriesDataMock: vi.fn(),
  fetchEnvironmentsMock: vi.fn(),
  fetchEnvInfoMock: vi.fn(),
  fetchGlobalsMock: vi.fn(),
  fetchMetricsDataMock: vi.fn(),
  fetchQualityGateResultsMock: vi.fn(),
  fetchResolutionCategoriesDataMock: vi.fn(),
  fetchEnvTreesDataMock: vi.fn(),
  fetchTestResultMock: vi.fn(),
  fetchNavJsonMock: vi.fn().mockResolvedValue(["tr-1"]),
  fetchTreeFiltersDataMock: vi.fn(),
  migrateFilterParamMock: vi.fn(),
}));

// Mocks for all data fetching the App triggers during prefetch and on environment changes.
vi.mock("@allurereport/web-commons", async () => {
  const actual = await vi.importActual<typeof import("@allurereport/web-commons")>("@allurereport/web-commons");

  return {
    ...actual,
    ensureReportDataReady: ensureReportDataReadyMock,
    fetchReportJsonData: (path: string, options?: { signal?: AbortSignal }) =>
      path.endsWith("/nav.json") ? fetchNavJsonMock(path, options?.signal) : fetchReportJsonDataMock(path, options),
  };
});

vi.mock("@/stores", () => ({
  fetchReportStats: fetchReportStatsMock,
  fetchEnvStats: fetchEnvStatsMock,
  getLocale: getLocaleMock,
  waitForI18next: Promise.resolve(),
}));

vi.mock("@/stores/chart", () => ({ fetchPieChartData: fetchPieChartDataMock }));
vi.mock("@/stores/categories", () => ({ fetchCategoriesData: fetchCategoriesDataMock }));
vi.mock("@/stores/env", async () => {
  const actual = await vi.importActual<typeof import("@/stores/env")>("@/stores/env");

  return {
    ...actual,
    fetchEnvironments: fetchEnvironmentsMock,
  };
});
vi.mock("@/stores/envInfo", () => ({ fetchEnvInfo: fetchEnvInfoMock }));
vi.mock("@/stores/globals", () => ({ fetchGlobals: fetchGlobalsMock }));
vi.mock("@/stores/metrics", () => ({ fetchMetricsData: fetchMetricsDataMock }));
vi.mock("@/stores/qualityGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/qualityGate")>()),
  fetchQualityGateResults: fetchQualityGateResultsMock,
}));
vi.mock("@/stores/resolutionCategories", () => ({ fetchResolutionCategoriesData: fetchResolutionCategoriesDataMock }));
vi.mock("@/stores/tree", () => ({ fetchEnvTreesData: fetchEnvTreesDataMock }));
vi.mock("@/stores/testResults", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/testResults")>()),
  fetchTestResult: fetchTestResultMock,
}));
vi.mock("@/stores/treeFilters/actions", () => ({ fetchTreeFiltersData: fetchTreeFiltersDataMock }));
vi.mock("@/stores/treeFilters/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/treeFilters/utils")>()),
  migrateFilterParam: migrateFilterParamMock,
}));

// Stubs for the UI rendered by the App — only the loader and the data fetching effects matter here.
// Keep the shared UI bundle out of the timed app import; the real loader shell stays in App.
vi.mock("@allurereport/web-components/core", () => ({
  Spinner: () => null,
  SvgIcon: () => null,
  allureIcons: { reportLogo: "report-logo" },
}));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("@/components/Header", () => ({ Header: () => null }));
vi.mock("@/components/HotkeysProvider", () => ({ HotkeysProvider: () => null }));
vi.mock("@/components/KeyboardShortcuts", () => ({ KeyboardShortcuts: () => null }));
vi.mock("@/components/Modal", () => ({ ModalComponent: () => null }));
vi.mock("@/components/SectionSwitcher", () => ({ SectionSwitcher: () => null }));

import { currentEnvironment, environmentsStore, fetchTestEnvGroup, testEnvGroupStore } from "@/stores/env";
import { currentTrId } from "@/stores/testResult";

const selectEnvironment = async (envId: string) => {
  if (currentEnvironment.value === envId) {
    return;
  }

  await act(async () => {
    currentEnvironment.value = envId;
  });
  await waitFor(() => expect(fetchPieChartDataMock).toHaveBeenLastCalledWith(envId));
};

const queryInitialLoader = () => document.getElementById("allure-app-loader");

describe("App", () => {
  let initialLoaderWhilePending: HTMLElement | null = null;

  // index.tsx renders the app on import, so the module is imported once and the
  // environment switching scenarios run against the same mounted app.
  beforeAll(async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation(() => ({
        matches: false,
        media: "",
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    document.body.innerHTML = '<div id="allure-app-loader"></div><div id="app"></div>';

    currentEnvironment.value = "";
    environmentsStore.value = {
      loading: false,
      error: undefined,
      data: [
        { id: "env-1", name: "env-1" },
        { id: "env-2", name: "env-2" },
      ],
    };

    vi.stubGlobal("allureReportOptions", { reportUuid: "report-1" });

    // Hold the last prefetch request to observe the page while the report data is still loading.
    let finishPrefetch = () => {};

    fetchEnvStatsMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPrefetch = resolve;
        }),
    );

    await import("@/index");
    await waitFor(() => expect(fetchEnvStatsMock).toHaveBeenCalled());

    initialLoaderWhilePending = queryInitialLoader();
    finishPrefetch();

    await waitFor(() => {
      expect(screen.queryByTestId("loader")).not.toBeInTheDocument();
    });
  }, 30_000);

  it("should keep the initial loader until the report content is mounted", async () => {
    expect(initialLoaderWhilePending).toBeInstanceOf(HTMLElement);
    await waitFor(() => expect(queryInitialLoader()).toBeNull());
  });

  it("should fetch env-scoped data when an environment is selected", async () => {
    await selectEnvironment("");
    vi.clearAllMocks();

    await selectEnvironment("env-1");

    expect(fetchPieChartDataMock).toHaveBeenCalledTimes(1);
    expect(fetchPieChartDataMock).toHaveBeenCalledWith("env-1");
    expect(fetchCategoriesDataMock).toHaveBeenCalledTimes(1);
    expect(fetchCategoriesDataMock).toHaveBeenCalledWith("env-1");
    expect(fetchResolutionCategoriesDataMock).toHaveBeenCalledTimes(1);
    expect(fetchResolutionCategoriesDataMock).toHaveBeenCalledWith("env-1");
    expect(fetchEnvTreesDataMock).toHaveBeenCalledTimes(1);
    expect(fetchEnvTreesDataMock).toHaveBeenCalledWith(["env-1"]);
    expect(fetchEnvStatsMock).toHaveBeenCalledTimes(1);
    expect(fetchEnvStatsMock).toHaveBeenCalledWith(["env-1"]);
    expect(fetchGlobalsMock).not.toHaveBeenCalled();
    expect(fetchTreeFiltersDataMock).not.toHaveBeenCalled();
  });

  it("should refetch pie chart and categories data when switching back to all environments", async () => {
    await selectEnvironment("env-2");
    vi.clearAllMocks();

    await selectEnvironment("");

    expect(fetchPieChartDataMock).toHaveBeenCalledTimes(1);
    expect(fetchPieChartDataMock).toHaveBeenCalledWith("");
    expect(fetchCategoriesDataMock).toHaveBeenCalledTimes(1);
    expect(fetchCategoriesDataMock).toHaveBeenCalledWith("");
    expect(fetchResolutionCategoriesDataMock).toHaveBeenCalledTimes(1);
    expect(fetchResolutionCategoriesDataMock).toHaveBeenCalledWith("");
    expect(fetchEnvTreesDataMock).toHaveBeenCalledWith(["env-1", "env-2"]);
    expect(fetchEnvStatsMock).not.toHaveBeenCalled();
  });

  const openResult = async (environment: string) => {
    const { navigateToPlainTestResult } = await import("@/stores/router");

    await selectEnvironment(environment);
    const opening = currentTrId.peek() !== "tr-1";
    vi.clearAllMocks();

    await act(async () => {
      navigateToPlainTestResult({ testResultId: "tr-1" });
    });
    if (opening) {
      await waitFor(() => expect(fetchNavJsonMock).toHaveBeenCalled());
    }
    vi.clearAllMocks();
  };

  it.each(["report-2", undefined])("should reload the open result for report UUID %s", async (uuid) => {
    await openResult("env-1");

    const originalWindow = window;
    const reload = vi.fn();

    vi.stubGlobal("window", { location: { reload } });
    try {
      await originalWindow.__allureLiveReload?.(uuid);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(fetchTestResultMock).not.toHaveBeenCalled();
      expect(fetchGlobalsMock).not.toHaveBeenCalled();
      expect(fetchTreeFiltersDataMock).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("window", originalWindow);
    }
  });

  it("reads a cached environment group again only after a live update", async () => {
    await openResult("");
    const first = { testResultsByEnv: { Chrome: "tr-1" } };
    const next = { testResultsByEnv: { Chrome: "tr-1", Firefox: "tr-2" } };
    fetchReportJsonDataMock.mockResolvedValueOnce(first);
    await fetchTestEnvGroup("login");
    await fetchTestEnvGroup("login");
    expect(fetchReportJsonDataMock).toHaveBeenCalledTimes(1);
    expect(testEnvGroupStore("login").value.data).toEqual(first);

    await window.__allureLiveReload?.("report-1");

    fetchReportJsonDataMock.mockClear();
    await fetchReportJsonDataMock.withImplementation(
      async () => next,
      async () => {
        await fetchTestEnvGroup("login");
        await fetchTestEnvGroup("login");
      },
    );
    expect(testEnvGroupStore("login").value.data).toEqual(next);
    expect(fetchReportJsonDataMock).toHaveBeenCalledTimes(1);
  });

  it.each(["success", "failure"])("ignores a late environment group %s after a live update", async (outcome) => {
    await openResult("");
    const pending = Promise.withResolvers<unknown>();
    fetchReportJsonDataMock.mockReturnValueOnce(pending.promise);
    const previous = fetchTestEnvGroup(outcome);

    await window.__allureLiveReload?.("report-1");

    const next = { testResultsByEnv: { Chrome: "tr-1", Firefox: "tr-2" } };
    fetchReportJsonDataMock.mockResolvedValueOnce(next);
    await fetchTestEnvGroup(outcome);
    if (outcome === "success") {
      pending.resolve({ testResultsByEnv: { Chrome: "tr-1" } });
    } else {
      pending.reject(new Error("Previous group unavailable"));
    }
    await previous;

    expect(testEnvGroupStore(outcome).value.data).toEqual(next);
    expect(testEnvGroupStore(outcome).value.error).toBeUndefined();
    expect(testEnvGroupStore(outcome).value.loading).toBe(false);
  });

  it.each(["first", "second"])("isolates a late group response when the %s group fails", async (failed) => {
    await openResult("");
    await window.__allureLiveReload?.("report-1");
    const pending = Promise.withResolvers<unknown>();
    const data = { testResultsByEnv: { Chrome: "tr-1" } };
    const error = new Error("Group unavailable");
    fetchReportJsonDataMock.mockReturnValueOnce(pending.promise);
    const first = fetchTestEnvGroup("first");
    if (failed === "first") {
      fetchReportJsonDataMock.mockResolvedValueOnce(data);
    } else {
      fetchReportJsonDataMock.mockRejectedValueOnce(error);
    }
    await fetchTestEnvGroup("second");
    if (failed === "first") {
      pending.reject(error);
    } else {
      pending.resolve(data);
    }
    await first;

    const other = failed === "first" ? "second" : "first";
    expect(testEnvGroupStore(other).value.data).toEqual(data);
    expect(testEnvGroupStore(other).value.error).toBeUndefined();
    expect(testEnvGroupStore(failed).value.error).toBe(error.message);

    fetchReportJsonDataMock.mockResolvedValueOnce(data);
    await fetchTestEnvGroup(failed);
    expect(testEnvGroupStore(failed).value.data).toEqual(data);
    expect(testEnvGroupStore(failed).value.error).toBeUndefined();
  });

  it.each(["", "env-1"])("refreshes report widgets once for an open result in environment '%s'", async (env) => {
    await openResult(env);

    await window.__allureLiveReload?.("report-1");

    expect(fetchGlobalsMock).toHaveBeenCalledTimes(1);
    expect(fetchTreeFiltersDataMock).toHaveBeenCalledTimes(1);
    expect(fetchQualityGateResultsMock).toHaveBeenCalledTimes(1);
    expect(fetchEnvInfoMock).toHaveBeenCalledTimes(1);
    expect(fetchReportJsonDataMock).toHaveBeenCalledWith("widgets/live.json", { bustCache: true });
    expect(fetchMetricsDataMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { reportUuid: "report-1", sections: [] },
    { reportUuid: "report-2", sections: ["metrics"] },
  ])("ignores a leftover metrics file when the current report has no metrics ($reportUuid)", async (info) => {
    await openResult("");
    fetchReportJsonDataMock.mockResolvedValueOnce(info);

    await window.__allureLiveReload?.("report-1");

    expect(fetchMetricsDataMock).not.toHaveBeenCalled();
  });

  it.each([
    { sections: ["metrics"], reads: 1 },
    { sections: [], reads: 0 },
  ])("uses the last known sections when live metadata fails (metrics reads: $reads)", async ({ sections, reads }) => {
    await openResult("");
    fetchReportJsonDataMock.mockResolvedValueOnce({ reportUuid: "report-1", sections });
    await window.__allureLiveReload?.("report-1");
    fetchMetricsDataMock.mockClear();

    const error = new Error("Failed to fetch live.json");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      fetchReportJsonDataMock.mockRejectedValueOnce(error);
      await window.__allureLiveReload?.("report-1");

      expect(log).toHaveBeenCalledWith(expect.any(String), error);
      expect(fetchMetricsDataMock).toHaveBeenCalledTimes(reads);
    } finally {
      log.mockRestore();
    }
  });

  it.each(["", "env-1"])(
    "only waits for the new list before loading a selected environment's navigation (%s)",
    async (env) => {
      await openResult(env);
      const started = Promise.withResolvers<void>();
      const list = Promise.withResolvers<void>();
      fetchEnvironmentsMock.mockImplementationOnce(() => {
        started.resolve();
        return list.promise;
      });

      const refresh = window.__allureLiveReload?.("report-1");
      await started.promise;
      try {
        expect(fetchNavJsonMock).toHaveBeenCalledTimes(env ? 0 : 1);
        expect(fetchEnvTreesDataMock).not.toHaveBeenCalled();
      } finally {
        list.resolve();
        await refresh;
      }
      expect(fetchNavJsonMock).toHaveBeenCalledTimes(1);
      expect(fetchNavJsonMock.mock.calls[0][0]).toBe(env ? "widgets/env-1/nav.json" : "widgets/nav.json");
      expect(fetchEnvTreesDataMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["success", "failure", "superseded", "closed"])(
    "uses the latest navigation after switching away from All and back during a refresh (%s)",
    async (outcome) => {
      await openResult("");
      const list = Promise.withResolvers<void>();
      fetchEnvironmentsMock.mockReturnValueOnce(list.promise);
      const refresh = window.__allureLiveReload?.("report-1");
      await waitFor(() => expect(fetchNavJsonMock).toHaveBeenCalledTimes(1));
      await selectEnvironment("env-1");

      const last = Promise.withResolvers<string[]>();
      fetchNavJsonMock.mockImplementationOnce((_path: string, signal?: AbortSignal) => {
        signal?.addEventListener("abort", () => last.reject(signal.reason), { once: true });
        return last.promise;
      });
      await selectEnvironment("");
      expect(fetchNavJsonMock).toHaveBeenCalledTimes(3);
      list.resolve();
      await waitFor(() => expect(fetchEnvStatsMock).toHaveBeenCalledWith(["env-1", "env-2"], { force: true }));
      if (outcome === "superseded" || outcome === "closed") {
        try {
          if (outcome === "closed") {
            const { navigateToResultsRoot } = await import("@/stores/router");
            await act(async () => navigateToResultsRoot());
          } else {
            await selectEnvironment("env-2");
          }
          const done = vi.fn();
          void refresh?.then(done);
          await waitFor(() => expect(done).toHaveBeenCalledOnce());
        } finally {
          last.resolve([]);
        }
      } else if (outcome === "success") {
        last.resolve(["tr-1"]);
      } else {
        last.reject(new Error("Navigation unavailable"));
      }
      await refresh;

      expect(fetchNavJsonMock).toHaveBeenCalledTimes(outcome === "success" || outcome === "closed" ? 3 : 4);
      expect(fetchNavJsonMock.mock.lastCall?.[0]).toBe(
        outcome === "superseded" ? "widgets/env-2/nav.json" : "widgets/nav.json",
      );
    },
  );

  it("should reload trees and totals for the environments in the updated report", async () => {
    await openResult("");

    const previous = environmentsStore.value;

    fetchEnvironmentsMock.mockImplementationOnce(async () => {
      await Promise.resolve();
      environmentsStore.value = { ...previous, data: [{ id: "env-new", name: "New" }] };
    });
    try {
      await window.__allureLiveReload?.("report-1");
      expect(fetchReportStatsMock).toHaveBeenCalledTimes(1);
      expect(fetchEnvStatsMock).toHaveBeenCalledWith(["env-new"], { force: true });
      expect(fetchEnvTreesDataMock).toHaveBeenCalledWith(["env-new"], { force: true });
      expect(fetchPieChartDataMock).toHaveBeenCalledWith("");
    } finally {
      environmentsStore.value = previous;
    }
  });

  it("should force-refresh the open result, tree and widgets for the selected environment", async () => {
    await openResult("env-1");

    await window.__allureLiveReload?.("report-1");

    expect(fetchReportStatsMock).toHaveBeenCalledTimes(1);
    expect(fetchEnvironmentsMock).toHaveBeenCalledTimes(1);
    expect(fetchEnvStatsMock).toHaveBeenCalledWith(["env-1", "env-2"], { force: true });
    expect(fetchPieChartDataMock).toHaveBeenCalledWith("env-1");
    expect(fetchTestResultMock).toHaveBeenCalledWith("tr-1", { force: true });
    expect(fetchNavJsonMock.mock.calls[0][0]).toBe("widgets/env-1/nav.json");
    expect(fetchEnvTreesDataMock).toHaveBeenCalledWith(["env-1"], { force: true });
    expect(fetchCategoriesDataMock).toHaveBeenCalledWith("env-1", { force: true });
    expect(fetchResolutionCategoriesDataMock).toHaveBeenCalledWith("env-1", { force: true });
  });
});

describe("App with a broken component", () => {
  afterEach(() => {
    vi.doUnmock("@/components/Footer");
    vi.resetModules();
  });

  it("should remove the initial loader when a component throws in a layout effect", async () => {
    // A throwing layout effect makes Preact drop the remaining ones, including those of the App itself.
    const brokenEffect = vi.fn(() => {
      throw new Error("broken footer");
    });

    vi.resetModules();
    vi.doMock("@/components/Footer", async () => {
      const { useLayoutEffect } = await import("preact/hooks");

      return {
        Footer: () => {
          useLayoutEffect(brokenEffect, []);

          return <footer data-testid="broken-footer" />;
        },
      };
    });
    fetchEnvStatsMock.mockClear();
    document.body.innerHTML = '<div id="allure-app-loader"></div><div id="app"></div>';

    let finishPrefetch = () => {};

    fetchEnvStatsMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPrefetch = resolve;
        }),
    );

    await import("@/index");
    await waitFor(() => expect(fetchEnvStatsMock).toHaveBeenCalled());
    expect(queryInitialLoader()).toBeInstanceOf(HTMLElement);

    // act() contains the error, which would otherwise surface as an unhandled rejection.
    await act(async () => {
      finishPrefetch();
      await new Promise((resolve) => setTimeout(resolve));
    });

    expect(brokenEffect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("broken-footer")).toBeInTheDocument();
    await waitFor(() => expect(queryInitialLoader()).toBeNull());
  });
});
