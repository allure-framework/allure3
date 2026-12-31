import { DEFAULT_ENVIRONMENT } from "@allurereport/core-api";
import { ArrowButton, Loadable, SvgIcon, Text, Tree, allureIcons } from "@allurereport/web-components/core";
import { useId, useMemo, useState } from "preact/hooks";
import type { ReportQualityGateResult, ReportTree } from "types";

import { MetadataButton } from "@/components/MetadataButton";
import { TrError } from "@/components/TestResult/TrError";
import { useI18n } from "@/stores";
import { currentEnvironment, environmentNameById } from "@/stores/env";
import { qualityGateStore } from "@/stores/qualityGate";
import { navigateToTestResult } from "@/stores/router";
import { currentTrId } from "@/stores/testResult";
import { isTreeOpened, toggleTree } from "@/stores/tree";
import { formatTimeRange } from "@/utils/time";
import { compactTreeGroups, createTreeLocalizer, getTreeControlLabels } from "@/utils/tree";
import { createRecursiveTree } from "@/utils/treeFilters";

import * as styles from "./styles.scss";

const QualityGateTestResultsTree = ({ tree }: { tree: ReportTree }) => {
  const { t } = useI18n("ui");
  const { t: tControls } = useI18n("controls");
  const { t: tooltip } = useI18n("transitions");
  const rootId = useId();
  const [toggledGroups, setToggledGroups] = useState(new Set<string>());
  const recursiveTree = useMemo(
    () =>
      createRecursiveTree({
        group: { ...tree.root, nodeId: rootId, name: "", statistic: { total: 0 } },
        groupsById: tree.groupsById,
        leavesById: tree.leavesById,
        filterPredicate: () => true,
        sortBy: "order,asc",
      }),
    [tree, rootId],
  );
  const localizedTree = useMemo(
    () =>
      createTreeLocalizer({
        tooltip: (key: string, options?: Record<string, unknown>) =>
          tooltip(`description.${key}`, options as Record<string, string>),
        timeRange: formatTimeRange,
      })(compactTreeGroups(recursiveTree, tree.groupsById)),
    [recursiveTree, tree.groupsById, tooltip],
  );
  const toggleTree = (id: string) => {
    setToggledGroups((current) => {
      const next = new Set(current);

      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }

      return next;
    });
  };

  if (recursiveTree.statistic.total === 0) {
    return null;
  }

  return (
    <div
      className={styles["report-quality-gate-result-test-results"]}
      data-testid="quality-gate-result-test-results-title"
    >
      <Tree
        name={t("relatedTestResults", { count: recursiveTree.statistic.total })}
        tree={localizedTree}
        statistic={recursiveTree.statistic}
        reportStatistic={recursiveTree.statistic}
        collapsedTrees={toggledGroups}
        toggleTree={toggleTree}
        isGroupOpened={(id) => toggledGroups.has(id)}
        navigateTo={(testResultId) => navigateToTestResult({ testResultId })}
        routeId={currentTrId.value}
        {...getTreeControlLabels(tControls)}
        root
      />
    </div>
  );
};

const QualityGateResultItem = ({ result, id }: { result: ReportQualityGateResult; id: string }) => {
  const { t } = useI18n("ui");
  const { t: statusLabel } = useI18n("statuses");
  const detailsId = useId();
  const passed = result.status === "passed";
  const isOpened = isTreeOpened(id, !passed);
  const [hasBeenOpened, setHasBeenOpened] = useState(isOpened);
  const command = result.source.command;
  const { message: ruleMessage, stderr, stdout } = result.details ?? {};
  const message = [ruleMessage, stderr, stdout].find((output) => output?.trim());
  const tree = result.testResultsTree;
  const relatedTree = tree?.root.leaves?.length || tree?.root.groups?.length ? tree : undefined;
  const hasDetails = Boolean(message || relatedTree);

  return (
    <li
      className={styles["report-quality-gate-result"]}
      data-testid="quality-gate-result"
      data-success={String(passed)}
    >
      <div className={styles["report-quality-gate-result-header"]}>
        <span className={styles["report-quality-gate-result-icons"]}>
          {hasDetails ? (
            <ArrowButton
              type="button"
              isOpened={isOpened}
              aria-label={result.key}
              aria-expanded={isOpened}
              aria-controls={detailsId}
              onClick={() => {
                setHasBeenOpened(true);
                toggleTree(id, !passed);
              }}
            />
          ) : (
            <span className={styles["report-quality-gate-result-arrow-spacer"]} />
          )}
          <SvgIcon
            id={passed ? allureIcons.solidCheckCircle : allureIcons.solidXCircle}
            className={
              styles[passed ? "report-quality-gate-result-icon-passed" : "report-quality-gate-result-icon-failed"]
            }
            role="img"
            aria-label={statusLabel(result.status)}
            data-testid={passed ? "quality-gate-result-passed-icon" : "quality-gate-result-failed-icon"}
          />
        </span>
        <Text size="m" bold data-testid="quality-gate-result-rule">
          {result.key}
        </Text>
      </div>
      <div className={styles["report-quality-gate-result-content"]}>
        {command && (
          <Text
            tag="p"
            size="s"
            className={styles["report-quality-gate-result-command"]}
            data-testid="quality-gate-result-command"
          >
            <code>{command}</code>
          </Text>
        )}
        {hasDetails && (
          <div id={detailsId} hidden={!isOpened}>
            {isOpened && message && (
              <TrError
                className={styles["report-quality-gate-result-error"]}
                message={message}
                status={result.status}
                title={passed ? t("success") : undefined}
                data-testid="quality-gate-result-message"
              />
            )}
            {(isOpened || hasBeenOpened) && relatedTree && <QualityGateTestResultsTree tree={relatedTree} />}
          </div>
        )}
      </div>
    </li>
  );
};

const QualityGateResultsList = ({
  results,
  environment,
}: {
  results: ReportQualityGateResult[];
  environment: string;
}) => {
  const items = useMemo(() => {
    // The same gate can be evaluated more than once in an environment.
    const occurrences = new Map<string, number>();

    return results
      .map((result) => {
        const gate = JSON.stringify([environment, result.source.type, result.key]);
        const occurrence = occurrences.get(gate) ?? 0;

        occurrences.set(gate, occurrence + 1);

        return { result, id: `quality-gate:${gate}:${occurrence}` };
      })
      .sort((a, b) => Number(a.result.status === "passed") - Number(b.result.status === "passed"));
  }, [results, environment]);

  return (
    <ul className={styles["report-quality-gate-results-list"]} data-testid="quality-gate-results-section-env-content">
      {items.map(({ result, id }) => (
        <QualityGateResultItem key={id} result={result} id={id} />
      ))}
    </ul>
  );
};

export const ReportQualityGateResults = () => {
  const { t } = useI18n("empty");
  const { t: tEnvironments } = useI18n("environments");
  const [collapsedEnvs, setCollapsedEnvs] = useState<string[]>([]);

  return (
    <Loadable
      source={qualityGateStore}
      renderError={(error) => <div role="alert">{error}</div>}
      renderData={(results) => {
        if (currentEnvironment.value) {
          const currentEnvResults = results[currentEnvironment.value] ?? [];

          if (!currentEnvResults.length) {
            return <div className={styles["report-quality-gate-results-empty"]}>{t("no-quality-gate-results")}</div>;
          }

          return <QualityGateResultsList results={currentEnvResults} environment={currentEnvironment.value} />;
        }

        const entries = Object.entries(results).filter(([, envResults]) => envResults.length > 0);

        if (!entries.length) {
          return <div className={styles["report-quality-gate-results-empty"]}>{t("no-quality-gate-results")}</div>;
        }

        // single default environment
        if (entries.length === 1 && entries[0][0] === DEFAULT_ENVIRONMENT) {
          const currentEnvResults = entries[0][1] ?? [];

          if (!currentEnvResults.length) {
            return <div className={styles["report-quality-gate-results-empty"]}>{t("no-quality-gate-results")}</div>;
          }

          return <QualityGateResultsList results={currentEnvResults} environment={DEFAULT_ENVIRONMENT} />;
        }

        return (
          <div className={styles["report-quality-gate-results"]}>
            {entries.map(([env, envResults]) => {
              const isOpened = !collapsedEnvs.includes(env);
              const toggleEnv = () => {
                setCollapsedEnvs((prev) => (isOpened ? prev.concat(env) : prev.filter((e) => e !== env)));
              };

              return (
                <div
                  key={env}
                  className={styles["report-quality-gate-section"]}
                  data-testid={"quality-gate-results-section"}
                >
                  <MetadataButton
                    isOpened={isOpened}
                    setIsOpen={toggleEnv}
                    title={`${tEnvironments("environment", { count: 1 })}: "${environmentNameById(env)}"`}
                    titleTooltipText={environmentNameById(env)}
                    truncateTitle
                    counter={envResults.length}
                    data-testid={"quality-gate-results-section-env-button"}
                  />
                  {isOpened && <QualityGateResultsList results={envResults} environment={env} />}
                </div>
              );
            })}
          </div>
        );
      }}
    />
  );
};
