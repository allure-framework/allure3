import { type TestEnvGroupData, getRealEnvsCount } from "@allurereport/core-api";
import { Loadable } from "@allurereport/web-components/core";
import type { FunctionalComponent } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { ReportTestResult } from "types";

import { TrEnvironmentItem } from "@/components/TestResult/TrEnvironmentItem";
import { useI18n } from "@/stores";
import { environmentNameById, testEnvGroupId, testEnvGroupsStore } from "@/stores/env";
import { type TestResultLoadError, fetchTestResult, testResultStore } from "@/stores/testResults";

import * as styles from "./styles.scss";

export const TrEnvironmentSection: FunctionalComponent<{
  env: string;
  activeTestResultId: string;
  testResultId: string;
}> = ({ env, activeTestResultId, testResultId }) => {
  const { t } = useI18n("ui");
  const [error, setError] = useState<TestResultLoadError>();

  useEffect(() => {
    void fetchTestResult(testResultId).then(setError);
  }, [testResultId]);

  if (error && !testResultStore.value.data?.[testResultId]) {
    return (
      <div role="alert" className={styles["test-result-environment-error"]}>
        <strong>{env}</strong> {error.status ? `${t("error")} ${error.status}` : error.message}
      </div>
    );
  }

  return (
    <Loadable<Record<string, ReportTestResult>, ReportTestResult | undefined>
      source={testResultStore}
      transformData={(data) => data[testResultId]}
      renderData={(tr) =>
        tr && <TrEnvironmentItem env={env} testResult={tr} current={activeTestResultId === testResultId} />
      }
    />
  );
};

export const TrEnvironmentsView: FunctionalComponent<{
  testResult: ReportTestResult;
}> = ({ testResult }) => {
  const { t } = useI18n("empty");

  return (
    <div className={styles["test-result-environments"]}>
      <Loadable<Record<string, TestEnvGroupData | undefined>, TestEnvGroupData | undefined>
        source={testEnvGroupsStore}
        renderData={(group) => {
          if (!group || !getRealEnvsCount(group)) {
            return <div className={styles["test-result-empty"]}>{t("no-environments-results")}</div>;
          }

          const envs = Object.entries(group.testResultsByEnv).sort(([a], [b]) => b.localeCompare(a));

          return (
            <ul>
              {envs.map(([env, trId]) => {
                return (
                  <li key={`${env}-${trId}`}>
                    <TrEnvironmentSection
                      env={environmentNameById(env)}
                      testResultId={trId}
                      activeTestResultId={testResult.id}
                    />
                  </li>
                );
              })}
            </ul>
          );
        }}
        transformData={(groups) => {
          const groupId = testEnvGroupId(testResult);

          return groupId ? groups[groupId] : undefined;
        }}
      />
    </div>
  );
};
