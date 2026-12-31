import { type TestEnvGroupData, getRealEnvsCount } from "@allurereport/core-api";
import { Loadable } from "@allurereport/web-components/core";
import type { FunctionalComponent } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { ReportTestResult } from "types";

import { TrEnvironmentItem } from "@/components/TestResult/TrEnvironmentItem";
import { useI18n } from "@/stores";
import { environmentNameById, environmentsStore, testEnvGroupId, testEnvGroupStore } from "@/stores/env";
import { type TestResultLoadError, fetchTestResult, testResultStore } from "@/stores/testResults";

import * as styles from "./styles.scss";

export const TrEnvironmentSection: FunctionalComponent<{
  env: string;
  group: TestEnvGroupData;
  activeTestResultId: string;
  testResultId: string;
}> = ({ env, group, activeTestResultId, testResultId }) => {
  const { t } = useI18n("ui");
  const [error, setError] = useState<TestResultLoadError>();

  useEffect(() => {
    // Retry when the group changes if the result file was missing on the first request.
    if (testResultStore.peek().data?.[testResultId]) {
      return;
    }

    let active = true;
    void fetchTestResult(testResultId).then((result) => {
      if (active) {
        setError(result);
      }
    });
    return () => {
      active = false;
    };
  }, [testResultId, group]);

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
      <Loadable
        source={testEnvGroupStore(testEnvGroupId(testResult))}
        renderData={(group) => {
          if (!group || !getRealEnvsCount(group)) {
            return <div className={styles["test-result-empty"]}>{t("no-environments-results")}</div>;
          }

          // Follow the report's environment order, the same as the results tree.
          const envOrder = new Map(environmentsStore.value.data.map(({ id }, index) => [id, index]));
          const envPosition = (id: string) => envOrder.get(id) ?? envOrder.size;
          const envs = Object.entries(group.testResultsByEnv).sort(([a], [b]) => envPosition(a) - envPosition(b));

          return (
            <ul>
              {envs.map(([env, trId]) => {
                return (
                  <li key={`${env}-${trId}`}>
                    <TrEnvironmentSection
                      env={environmentNameById(env)}
                      group={group}
                      testResultId={trId}
                      activeTestResultId={testResult.id}
                    />
                  </li>
                );
              })}
            </ul>
          );
        }}
      />
    </div>
  );
};
