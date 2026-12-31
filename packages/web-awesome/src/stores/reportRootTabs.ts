import { getReportOptions } from "@allurereport/web-commons";
import type { ReportOptions } from "types";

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

export const defaultTab = getReportOptions<ReportOptions>()?.defaultTab;

export const getAvailableReportRootTabs = (): ReportRootTabId[] => {
  const visible = {
    [REPORT_ROOT_TAB.QualityGate]: showQualityGateTab.value,
    [REPORT_ROOT_TAB.Results]: true,
    [REPORT_ROOT_TAB.Categories]: reportCategories.value?.roots?.length,
    [REPORT_ROOT_TAB.ResolutionCategories]: reportResolutionCategories.value?.groups.length,
    [REPORT_ROOT_TAB.GlobalAttachments]: globalsStore.value.data?.attachments?.length,
    [REPORT_ROOT_TAB.GlobalErrors]: globalsStore.value.data?.errors?.length,
  };
  return Object.values(REPORT_ROOT_TAB).filter((tab) => tab === defaultTab || visible[tab]);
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
