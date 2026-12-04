import { createRoute, navigateTo as routerNavigateTo } from "@allurereport/web-commons";
import { computed } from "@preact/signals";

export const REPORT_ROOT_TAB = {
  Results: "results",
  Categories: "categories",
  QualityGate: "qualityGate",
  GlobalAttachments: "globalAttachments",
  GlobalErrors: "globalErrors",
  ResolutionCategories: "resolutionCategories",
} as const;

export type ReportRootTabId = (typeof REPORT_ROOT_TAB)[keyof typeof REPORT_ROOT_TAB];

const directTestResultRoute = computed(() =>
  createRoute<{ testResultId: string; tab?: string }>("/testresult/:testResultId/:tab?"),
);

const plainTestResultPath = () =>
  directTestResultRoute.value.matches ? "/testresult/:testResultId/:tab?" : "/:testResultId/:tab?";

const normalizeTab = (tab?: string) => (tab && tab !== "overview" ? tab : undefined);

export const navigateToTestResult = (params: { testResultId: string; tab?: string }, replace = false) => {
  const rootTab = rootTabRoute.value.params.rootTab;
  const normalized = { ...params, tab: normalizeTab(params.tab) };
  if (rootTabRoute.value.matches && rootTab !== REPORT_ROOT_TAB.Results) {
    navigateToRootTabTestResult({ ...normalized, rootTab }, replace);
  } else {
    routerNavigateTo({ path: plainTestResultPath(), params: normalized, keepSearchParams: true, replace });
  }
};

export const navigateToPlainTestResult = (params: { testResultId: string; tab?: string }, replace = false) => {
  const normalized = { ...params, tab: normalizeTab(params.tab) };
  routerNavigateTo({ path: "/:testResultId/:tab?", params: normalized, keepSearchParams: true, replace });
};

export const navigateToTestResultTab = (params: { testResultId: string; tab: string }) =>
  navigateToTestResult(params, true);

export const navigateToResultsRoot = () => {
  navigateToRootTabRoot({ rootTab: REPORT_ROOT_TAB.Results });
};

export const navigateToCategoriesRoot = () => {
  routerNavigateTo({ path: "/categories", keepSearchParams: true });
};

export const navigateToRootTabRoot = (params: { rootTab: ReportRootTabId }, replace = false) => {
  routerNavigateTo({ path: "/:rootTab", params, keepSearchParams: true, replace });
};

export const navigateToRootTabTestResult = (
  params: { rootTab: ReportRootTabId; testResultId: string; tab?: string },
  replace = false,
) => {
  const normalized = { ...params, tab: normalizeTab(params.tab) };
  routerNavigateTo({ path: "/:rootTab/:testResultId/:tab?", params: normalized, keepSearchParams: true, replace });
};

export const SECTION_ROUTE_NAMES = ["charts", "timeline", "metrics"] as const;

export type SectionRouteName = (typeof SECTION_ROUTE_NAMES)[number];

export const navigateToSection = (params: { section: SectionRouteName }, replace = false) => {
  routerNavigateTo({ path: "/:section", params, keepSearchParams: true, replace });
};

const rootTabs: readonly string[] = Object.values(REPORT_ROOT_TAB);

export const rootTabRoute = computed(() =>
  createRoute<{ rootTab: ReportRootTabId; testResultId?: string; tab?: string }>(
    "/:rootTab/:testResultId?/:tab?",
    ({ params }) => rootTabs.includes(params.rootTab) && params.rootTab !== params.testResultId,
  ),
);

export const categoriesRoute = computed(() =>
  createRoute<{ testResultId?: string; tab?: string }>("/categories/:testResultId?/:tab?"),
);

export const testResultRoute = computed(() => {
  if (directTestResultRoute.value.matches) {
    return directTestResultRoute.value;
  }

  return createRoute<{ testResultId: string; tab?: string }>("/:testResultId/:tab?", ({ params }) => {
    return (
      !!params.testResultId &&
      params.testResultId !== "categories" &&
      params.testResultId !== "testresult" &&
      !SECTION_ROUTE_NAMES.includes(params.testResultId as SectionRouteName) &&
      !rootTabs.includes(params.testResultId)
    );
  });
});

export const sectionRoute = computed(() =>
  createRoute<{ section: SectionRouteName }>("/:section", ({ params }) => {
    return SECTION_ROUTE_NAMES.includes(params.section);
  }),
);

export const openInNewTab = (path: string) => {
  if (typeof window === "undefined") {
    return;
  }

  window.open(`#${path}`, "_blank");
};
