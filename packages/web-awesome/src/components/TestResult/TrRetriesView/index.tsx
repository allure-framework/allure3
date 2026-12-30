import { EmptyView } from "@allurereport/web-components/core";
import type { FunctionalComponent } from "preact";
import type { ReportTestResult } from "types";

import { TrRetriesItem } from "@/components/TestResult/TrRetriesView/TrRetriesItem";
import { useI18n } from "@/stores";
import { getAttempts } from "@/utils/attempts";

import * as styles from "./styles.scss";

export const TrRetriesView: FunctionalComponent<{
  testResult: ReportTestResult;
}> = ({ testResult }) => {
  const attempts = getAttempts(testResult);
  const { t } = useI18n("empty");

  return (
    <div className={styles["test-result-retries"]}>
      {attempts.length ? (
        attempts.map((item) => (
          <TrRetriesItem
            testResultItem={item.testResult}
            key={item.testResult.id}
            attempt={item.attempt}
            isFinal={item.attempt === attempts.length}
            isCurrent={item.testResult.id === testResult.id}
          />
        ))
      ) : (
        <EmptyView description={t("no-retries-results")} />
      )}
    </div>
  );
};
