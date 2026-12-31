import { ensureReportDataReady, getReportOptions, testPlatform } from "@allurereport/web-commons";
import { Spinner, SvgIcon, allureIcons } from "@allurereport/web-components/core";

import "@allurereport/web-components/index.css";
import { computed, effect, useSignalEffect } from "@preact/signals";
import clsx from "clsx";
import { render } from "preact";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import type { ReportOptions } from "types";

import "@/assets/scss/index.scss";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { HotkeysProvider } from "@/components/HotkeysProvider";
import { KeyboardShortcuts } from "@/components/KeyboardShortcuts";
import { ModalComponent } from "@/components/Modal";
import { SectionSwitcher } from "@/components/SectionSwitcher";
import { fetchEnvStats, fetchReportStats, getLocale, waitForI18next } from "@/stores";
import { fetchCategoriesData } from "@/stores/categories";
import { fetchPieChartData } from "@/stores/chart";
import { currentEnvironment, environmentsStore, fetchEnvironments, invalidateTestEnvGroups } from "@/stores/env";
import { fetchEnvInfo } from "@/stores/envInfo";
import { fetchGlobals } from "@/stores/globals";
import { isLayoutLoading, layoutStore } from "@/stores/layout";
import { fetchMetricsData } from "@/stores/metrics";
import { cancelTestResultNav, fetchTestResult, fetchTestResultNav, refreshTestResultNav } from "@/stores/testResults";
import { fetchEnvTreesData } from "@/stores/tree";

import { fetchQualityGateResults } from "./stores/qualityGate";
import { fetchLiveReportInfo } from "./stores/reportInfo";
import { fetchResolutionCategoriesData } from "./stores/resolutionCategories";
import { rootTabRoute, testResultRoute } from "./stores/router";
import { availableSections, currentSection, resolveReportLanding } from "./stores/sections";
import { currentTrId } from "./stores/testResult";
import { fetchTreeFiltersData } from "./stores/treeFilters/actions";
import { migrateFilterParam } from "./stores/treeFilters/utils";

import * as styles from "./styles.scss";

const isMac = testPlatform(/^Mac/i);

const Loader = () => {
  return (
    <div className={clsx(styles.loader, isLayoutLoading.value ? styles.loading : "")} data-testid="loader">
      <SvgIcon id={allureIcons.reportLogo} size={"m"} />
      <Spinner />
    </div>
  );
};

const isTestResultRoute = computed(() => testResultRoute.value.matches || !!rootTabRoute.value.params.testResultId);

const removeInitialLoader = () => {
  document.getElementById("allure-app-loader")?.remove();
};

const getEnvironmentIds = () =>
  environmentsStore
    .peek()
    .data.map(({ id }) => id)
    .filter(Boolean);

const fetchReportWidgets = () =>
  Promise.all([fetchReportStats(), fetchEnvInfo(), fetchGlobals(), fetchQualityGateResults()]);

const refreshReportInfo = async (reportUuid: string) => {
  const info = await fetchLiveReportInfo(reportUuid);

  if (info?.sections?.includes("metrics")) {
    await fetchMetricsData();
  }
};

const refreshEnvironmentData = async () => {
  const environments = fetchEnvironments();
  const navigation = refreshTestResultNav(environments);

  await environments;
  const env = currentEnvironment.peek();
  const environmentIds = getEnvironmentIds();

  await Promise.all([
    navigation,
    fetchEnvTreesData(env ? [env] : environmentIds, { force: true }),
    fetchEnvStats(environmentIds, { force: true }),
    fetchPieChartData(env),
    fetchCategoriesData(env, { force: true }),
    fetchResolutionCategoriesData(env, { force: true }),
  ]);
};

let initialLoad: Promise<void> | undefined;

window.__allureLiveReload = async (reportUuid) => {
  // Only updates to the same run can reuse the document's options and assets.
  if (reportUuid && reportUuid === getReportOptions<ReportOptions>()?.reportUuid) {
    // A slow initial response must not overwrite the next live update.
    await initialLoad;

    const testResultId = currentTrId.value;

    if (isTestResultRoute.value && testResultId) {
      invalidateTestEnvGroups();
      await Promise.all([
        fetchTestResult(testResultId, { force: true }),
        refreshEnvironmentData(),
        refreshReportInfo(reportUuid),
        fetchReportWidgets(),
        fetchTreeFiltersData(),
      ]);
      return;
    }
  }

  window.location.reload();
};

const App = () => {
  const className = styles[`layout-${currentSection.value !== "default" ? currentSection.value : layoutStore.value}`];
  const [prefetched, setPrefetched] = useState(false);

  useLayoutEffect(() => {
    if (prefetched) {
      return effect(resolveReportLanding);
    }
  }, [prefetched]);

  const prefetchData = async () => {
    try {
      const fns = [
        ensureReportDataReady,
        fetchReportWidgets,
        fetchPieChartData,
        fetchEnvironments,
        fetchCategoriesData,
        fetchResolutionCategoriesData,
      ];

      if (availableSections.peek().includes("metrics")) {
        fns.push(fetchMetricsData);
      }

      if (globalThis) {
        fns.unshift(getLocale);
      }

      await waitForI18next;
      await Promise.all(fns.map((fn) => fn(currentEnvironment.value)));

      const environmentIds = getEnvironmentIds();

      await fetchEnvTreesData(currentEnvironment.value ? [currentEnvironment.value] : environmentIds);
      await fetchEnvStats(environmentIds);
    } finally {
      // Choose the initial route before mounting any report view.
      resolveReportLanding();
      setPrefetched(true);
      // Keep the HTML loader until the content is mounted: large reports take a while to fetch and
      // render, and the page would stay blank meanwhile. The content renders before the next frame,
      // and a frame callback runs even if a component throws, so the loader can't cover the report.
      requestAnimationFrame(removeInitialLoader);
    }
  };

  useEffect(() => {
    initialLoad = prefetchData();
  }, []);

  useSignalEffect(() => {
    const envId = currentEnvironment.value;

    if (!prefetched) {
      return;
    }

    fetchPieChartData(envId);
    fetchCategoriesData(envId);
    fetchResolutionCategoriesData(envId);

    if (!envId) {
      fetchEnvTreesData(getEnvironmentIds());
      return;
    }

    fetchEnvTreesData([envId]);
    fetchEnvStats([envId]);
  });

  useSignalEffect(() => {
    const testResultId = currentTrId.value;
    if (isTestResultRoute.value && testResultId) {
      fetchTestResult(testResultId);
      fetchTestResultNav(currentEnvironment.value);
    } else {
      cancelTestResultNav();
    }
  });

  useEffect(() => {
    fetchTreeFiltersData();
  }, []);

  return (
    <>
      {!prefetched && <Loader />}
      {prefetched && (
        <>
          <HotkeysProvider />
          <div className={styles.main}>
            <Header className={className} />
            <SectionSwitcher />
            <Footer className={className} />
            <ModalComponent />
            <KeyboardShortcuts />
          </div>
        </>
      )}
    </>
  );
};

const rootElement = document.getElementById("app")!;

document.addEventListener("DOMContentLoaded", () => {
  if (isMac) {
    document.documentElement.setAttribute("data-os", "mac");
  }
});

migrateFilterParam();

render(<App />, rootElement);
