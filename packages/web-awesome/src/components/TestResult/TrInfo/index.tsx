import { type TestEnvGroupData, getRealEnvsCount } from "@allurereport/core-api";
import { formatDuration } from "@allurereport/core-api";
import { Counter, Heading, Loadable, Text, TooltipWrapper } from "@allurereport/web-components/core";
import clsx from "clsx";
import type { FunctionalComponent } from "preact";
import type { ReportTestResult } from "types";

import { TrFlaky } from "@/components/TestResult/TrInfo/TrFlaky";
import { TrRetriesStatusChange } from "@/components/TestResult/TrInfo/TrRetriesStatusChange";
import { TrNavigation } from "@/components/TestResult/TrNavigation";
import { TrPrevStatuses } from "@/components/TestResult/TrPrevStatuses";
import { TrSeverity } from "@/components/TestResult/TrSeverity";
import { TrStatus } from "@/components/TestResult/TrStatus";
import { TrTab, TrTabsList } from "@/components/TestResult/TrTabs";
import { testEnvGroupId, testEnvGroupsStore } from "@/stores/env";
import { isSplitMode } from "@/stores/layout";
import { useI18n } from "@/stores/locale";
import { formatTimeRange } from "@/utils/time";

import * as styles from "./styles.scss";

export type TrInfoProps = {
  testResult?: ReportTestResult;
};

export const TrInfo: FunctionalComponent<TrInfoProps> = ({ testResult }) => {
  const {
    name,
    status,
    flaky,
    retriesStatusChange,
    resolution,
    duration,
    labels,
    history,
    retries,
    attachments,
    start,
    stop,
    categories,
  } = testResult ?? {};
  const formattedDuration = formatDuration(duration as number);
  const timeRange = formatTimeRange(start, stop);
  const severity = labels?.find((label) => label.name === "severity")?.value ?? "normal";
  const categoryName = categories?.[0]?.name;
  const { t } = useI18n("ui");

  const Content = () => {
    return (
      <>
        {name && (
          <Heading data-testid="test-result-info-title" tag={"h1"} size={"s"} className={styles["test-result-name"]}>
            {name}
          </Heading>
        )}
        <div className={styles["test-result-info-data"]}>
          {!!status && <TrStatus status={status} />}
          {!!history?.length && <TrPrevStatuses history={history} />}
          {retriesStatusChange && <TrRetriesStatusChange />}
          <TrSeverity severity={severity} />
          {flaky && <TrFlaky />}
          {categoryName && (
            <Text tag={"div"} size={"s"} className={styles["test-result-category"]}>
              {t("category")}: {categoryName}
            </Text>
          )}
          <TooltipWrapper tooltipText={timeRange} isTriggerActive={Boolean(timeRange)}>
            <Text tag={"div"} size={"s"} bold className={styles["test-result-duration"]}>
              {formattedDuration}
            </Text>
          </TooltipWrapper>
        </div>
        <div className={styles["test-result-tabs"]}>
          <TrTabsList>
            <TrTab id="overview">{t("overview")}</TrTab>
            {resolution && (
              <TrTab id="resolutionCategories">
                <div className={styles["test-result-tab"]}>
                  {t("resolutionCategories")}
                  <Counter size={"s"} count={1} />
                </div>
              </TrTab>
            )}
            <TrTab id="history">
              <div className={styles["test-result-tab"]}>
                {t("history")}
                {!!history?.length && <Counter size={"s"} count={history?.length} />}
              </div>
            </TrTab>
            <TrTab id="retries">
              <div className={styles["test-result-tab"]}>
                {t("retries")}
                {!!retries?.length && <Counter size={"s"} count={retries?.length} />}
              </div>
            </TrTab>
            <TrTab id="attachments">
              <div className={styles["test-result-tab"]}>
                {t("attachments")}
                {!!attachments?.length && <Counter size={"s"} count={attachments?.length} />}
              </div>
            </TrTab>
            <Loadable<Record<string, TestEnvGroupData | undefined>, TestEnvGroupData | undefined>
              source={testEnvGroupsStore}
              transformData={(groups) => {
                const groupId = testEnvGroupId(testResult);

                return groupId ? groups?.[groupId] : undefined;
              }}
              renderData={(group) => {
                const envsCount = getRealEnvsCount(group);

                return (
                  <TrTab id="environments">
                    <div className={styles["test-result-tab"]}>
                      {t("environments")}
                      {!!envsCount && <Counter size={"s"} count={envsCount} />}
                    </div>
                  </TrTab>
                );
              }}
            />
          </TrTabsList>
        </div>
      </>
    );
  };

  return (
    <div className={clsx(styles["test-result-info"], isSplitMode.value && styles.sticky)}>
      <TrNavigation testResult={testResult} />
      {testResult && <Content />}
    </div>
  );
};
