import { reportCategories } from "@/stores/categories";
import { globalsStore } from "@/stores/globals";
import { showQualityGateTab } from "@/stores/qualityGate";
import { reportResolutionCategories } from "@/stores/resolutionCategories";
import {
  REPORT_ROOT_TAB,
  type ReportRootTabId,
  navigateToPlainTestResult,
  navigateToRootTabRoot,
  navigateToRootTabTestResult,
} from "@/stores/router";
import { currentTrId, trCurrentTab } from "@/stores/testResult";

export const getAvailableReportRootTabs = (): ReportRootTabId[] => {
  const tabs: ReportRootTabId[] = [REPORT_ROOT_TAB.Results];

  if (showQualityGateTab.value) {
    tabs.unshift(REPORT_ROOT_TAB.QualityGate);
  }

  if (reportCategories.value?.roots?.length) {
    tabs.push(REPORT_ROOT_TAB.Categories);
  }

  if (reportResolutionCategories.value?.groups.length) {
    tabs.push(REPORT_ROOT_TAB.ResolutionCategories);
  }

  if (globalsStore.value.data?.attachments?.length) {
    tabs.push(REPORT_ROOT_TAB.GlobalAttachments);
  }

  if (globalsStore.value.data?.errors?.length) {
    tabs.push(REPORT_ROOT_TAB.GlobalErrors);
  }

  return tabs;
};

export const navigateToReportRootTab = (tab: ReportRootTabId) => {
  if (!getAvailableReportRootTabs().includes(tab)) {
    return;
  }

  const testResultId = currentTrId.value;
  const trTab = trCurrentTab.value;

  if (tab === REPORT_ROOT_TAB.Results && testResultId) {
    navigateToPlainTestResult({ testResultId, tab: trTab });
    return;
  }

  if (testResultId) {
    navigateToRootTabTestResult({ rootTab: tab, testResultId, tab: trTab });
    return;
  }

  navigateToRootTabRoot({ rootTab: tab });
};
