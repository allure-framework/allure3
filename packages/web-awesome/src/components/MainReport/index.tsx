import { Counter } from "@allurereport/web-components/core";
import clsx from "clsx";
import type { ComponentChildren } from "preact";

import { NavTab, NavTabs, NavTabsList } from "@/components/NavTabs";
import { ReportBody } from "@/components/ReportBody";
import { ReportCategories } from "@/components/ReportCategories";
import { ReportGlobalAttachments } from "@/components/ReportGlobalAttachments";
import { ReportGlobalErrors } from "@/components/ReportGlobalErrors";
import { ReportHeader } from "@/components/ReportHeader";
import { ReportMetadata } from "@/components/ReportMetadata";
import { ReportResolutionCategories } from "@/components/ReportResolutionCategories";
import { reportStatsStore, statsByEnvStore, useI18n } from "@/stores";
import { categoriesStore, categoriesWithUnresolvedFailures } from "@/stores/categories";
import { currentEnvironment } from "@/stores/env";
import { globalsStore } from "@/stores/globals";
import { focusTreePane } from "@/stores/keyboard";
import { isSplitMode } from "@/stores/layout";
import { currentQualityGateResults, qualityGateStore } from "@/stores/qualityGate";
import { getAvailableReportRootTabs, navigateToReportRootTab } from "@/stores/reportRootTabs";
import { resolutionCategoriesStore } from "@/stores/resolutionCategories";
import { REPORT_ROOT_TAB, type ReportRootTabId, rootTabRoute } from "@/stores/router";
import { currentResultSummary } from "@/stores/tree";

import { ReportQualityGateResults } from "../ReportQualityGateResults";

import * as styles from "./styles.scss";

const viewsByTab = {
  [REPORT_ROOT_TAB.Results]: () => (
    <>
      <ReportMetadata />
      <ReportBody />
    </>
  ),
  [REPORT_ROOT_TAB.GlobalAttachments]: () => <ReportGlobalAttachments />,
  [REPORT_ROOT_TAB.GlobalErrors]: () => <ReportGlobalErrors />,
  [REPORT_ROOT_TAB.QualityGate]: () => <ReportQualityGateResults />,
  [REPORT_ROOT_TAB.Categories]: () => <ReportCategories />,
  [REPORT_ROOT_TAB.ResolutionCategories]: () => <ReportResolutionCategories />,
};

const activeTab = () => (rootTabRoute.value.matches ? rootTabRoute.value.params.rootTab : REPORT_ROOT_TAB.Results);

const RootTab = ({ id, children, title }: { id: ReportRootTabId; children: ComponentChildren; title?: string }) => (
  <NavTab
    id={id}
    title={title}
    isCurrentTab={activeTab() === id}
    onClick={() => {
      if (activeTab() !== id) {
        focusTreePane();
        navigateToReportRootTab(id);
      }
    }}
  >
    {children}
  </NavTab>
);

const MainReport = () => {
  const { t } = useI18n("tabs");
  const { t: statusLabel } = useI18n("statuses");
  const Content = viewsByTab[activeTab()];
  const gates = currentQualityGateResults.value;
  const failedGates = gates.filter(({ status }) => status === "failed").length;
  const env = currentEnvironment.value;
  const globals = globalsStore.value.data;
  const errors = env ? globals?.errorsByEnv?.[env] : globals?.errors;
  const attachments = env ? globals?.attachmentsByEnv?.[env] : globals?.attachments;
  const summary = currentResultSummary.value;
  const totalResults = (env ? statsByEnvStore.value.data[env] : reportStatsStore.value.data)?.total;
  const totalCategories = categoriesStore.value.data?.roots?.length;
  const affectedCategories = categoriesWithUnresolvedFailures.value;
  const badges: Record<ReportRootTabId, { total?: number; failed?: number; title?: string }> = {
    [REPORT_ROOT_TAB.QualityGate]: qualityGateStore.value.error
      ? {}
      : {
          total: gates.length,
          failed: failedGates,
          title: `${failedGates} ${statusLabel("failed")}, ${gates.length - failedGates} ${statusLabel("passed")}`,
        },
    [REPORT_ROOT_TAB.Results]: {
      total: totalResults,
      failed: summary?.unresolvedIds?.size,
      title:
        summary?.unresolvedIds &&
        t("resultFailures", {
          failed: summary.statusCounts.failed,
          broken: summary.statusCounts.broken,
          total: totalResults,
        }),
    },
    [REPORT_ROOT_TAB.Categories]: {
      total: totalCategories,
      failed: affectedCategories,
      title:
        affectedCategories === undefined
          ? undefined
          : t("categoryFailures", {
              affected: affectedCategories,
              total: totalCategories,
            }),
    },
    [REPORT_ROOT_TAB.ResolutionCategories]: { total: resolutionCategoriesStore.value.data?.groups.length },
    [REPORT_ROOT_TAB.GlobalAttachments]: { total: attachments?.length ?? 0 },
    [REPORT_ROOT_TAB.GlobalErrors]: { total: errors?.length ?? 0, failed: errors?.length },
  };

  return (
    <div
      className={clsx(styles.content, isSplitMode.value && styles["scroll-inside"])}
      onMouseDown={() => focusTreePane()}
      role="presentation"
    >
      <div className={styles["main-report-header"]}>
        <ReportHeader />
      </div>
      <div className={styles["main-report-tabs"]}>
        <NavTabs>
          <div>
            <div className={styles["main-report-tabs-nav"]}>
              <NavTabsList>
                {getAvailableReportRootTabs().map((id) => {
                  const { total, failed, title } = badges[id];
                  const count = failed || total;

                  return (
                    <RootTab key={id} id={id} title={title}>
                      {t(id === REPORT_ROOT_TAB.QualityGate ? "qualityGates" : id)}{" "}
                      {count !== undefined && <Counter status={failed ? "failed" : undefined} count={count} />}
                    </RootTab>
                  );
                })}
              </NavTabsList>
            </div>
            <div className={styles["main-report-tabs-content"]}>
              <Content />
            </div>
          </div>
        </NavTabs>
      </div>
    </div>
  );
};
export default MainReport;
