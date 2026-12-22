import { getReportOptions, router } from "@allurereport/web-commons";
import { computed, effect } from "@preact/signals";

import type { ReportOptions } from "../../types.js";
import { currentQualityGateResults, qualityGateStore } from "./qualityGate";
import { getReportInfo } from "./reportInfo";
import { defaultTab, getAvailableReportRootTabs } from "./reportRootTabs";
import {
  navigateToPlainTestResult,
  rootTabRoute,
  navigateToRootTabRoot,
  navigateToSection,
  REPORT_ROOT_TAB,
  SECTION_ROUTE_NAMES,
  sectionRoute,
  type SectionRouteName,
} from "./router";
import { hasActiveTreeFilters } from "./treeFilters/store";

const DEFAULT_SECTION = "default";

type Section = SectionRouteName | "default";

const reportOptions = getReportOptions<ReportOptions>();

const isKnownSection = (value: unknown): value is SectionRouteName =>
  SECTION_ROUTE_NAMES.includes(value as SectionRouteName);

export const availableSections = computed(() => {
  const sections = getReportInfo()?.sections;
  return Array.isArray(sections) ? [...new Set(sections.filter(isKnownSection))] : [];
});

const normalizeSection = (value: unknown): Section =>
  value === DEFAULT_SECTION || (isKnownSection(value) && availableSections.value.includes(value))
    ? value
    : DEFAULT_SECTION;

const landingTab = () => {
  if (hasActiveTreeFilters.value) {
    return REPORT_ROOT_TAB.Results;
  }

  if (defaultTab) {
    return defaultTab;
  }

  return qualityGateStore.value.error || currentQualityGateResults.value.length > 0
    ? REPORT_ROOT_TAB.QualityGate
    : REPORT_ROOT_TAB.Results;
};

export const resolveReportLanding = () => {
  const { rootTab, testResultId, tab } = rootTabRoute.value.params;
  const isTabUnavailable =
    rootTabRoute.value.matches &&
    rootTab !== REPORT_ROOT_TAB.Results &&
    !getAvailableReportRootTabs().includes(rootTab);

  if (isTabUnavailable && testResultId) {
    navigateToPlainTestResult({ testResultId, tab }, true);

    return;
  }

  // Saved Categories links still open the empty view when the tab is hidden.
  if (isTabUnavailable && rootTab !== REPORT_ROOT_TAB.Categories) {
    navigateToRootTabRoot({ rootTab: REPORT_ROOT_TAB.Results }, true);

    return;
  }

  if (router.value.pathParts.length > 0) {
    return;
  }

  const defaultSection = normalizeSection(reportOptions?.defaultSection);

  if (defaultSection !== DEFAULT_SECTION && !hasActiveTreeFilters.value) {
    navigateToSection({ section: defaultSection }, true);

    return;
  }

  navigateToRootTabRoot({ rootTab: landingTab() }, true);
};

export const currentSection = computed(() =>
  sectionRoute.value.matches ? normalizeSection(sectionRoute.value.params.section) : DEFAULT_SECTION,
);

effect(() => {
  const section = currentSection.value;

  if (section) {
    document.documentElement.setAttribute("data-section", section);
  }
});

export const setSection = (chosenSection: Section | string): void => {
  const section = normalizeSection(chosenSection);
  const isSectionChanged = currentSection.peek() !== section;

  if (section === DEFAULT_SECTION) {
    navigateToRootTabRoot({ rootTab: landingTab() });
    return;
  }

  if (isSectionChanged) {
    navigateToSection({ section });
  }
};
