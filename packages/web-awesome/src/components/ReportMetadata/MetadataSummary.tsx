import { type Statistic, type TestStatus, capitalize, statusesList } from "@allurereport/core-api";
import { computed } from "@preact/signals";
import type { FunctionalComponent } from "preact";

import MetadataItem, { type MetadataProps } from "@/components/ReportMetadata/MetadataItem";
import { MetadataTestType } from "@/components/ReportMetadata/MetadataTestType";
import { MetadataWithIcon } from "@/components/ReportMetadata/MetadataWithIcon";
import { useI18n } from "@/stores/locale";
import {
  setTreeFlaky,
  setTreeRetriesStatusChange,
  setTreeRetry,
  setTreeStatus,
  setTreeTransitions,
  treeFlaky,
  treeRetriesStatusChange,
  treeRetry,
  treeStatus,
  treeTransitions,
} from "@/stores/treeFilters/store";

import * as styles from "@/components/ReportMetadata/styles.scss";

export interface MetadataSummaryProps {
  stats: Statistic;
  statusCounts?: Partial<Record<TestStatus, number>>;
}

const metadataTestsTypes = [
  "flaky",
  "new",
  "retries",
  "retriesStatusChange",
] as const satisfies readonly (keyof Statistic)[];
const emptyMetadataCount = "-";

const applyTotalFilter = () => {
  setTreeStatus("total");
  setTreeFlaky(false);
  setTreeRetry(false);
  setTreeRetriesStatusChange(false);
  setTreeTransitions([]);
};

const applyMetadataFilter = (type: keyof Statistic) => {
  if (type === "flaky") {
    setTreeFlaky(!treeFlaky.value);
  }

  if (type === "new") {
    setTreeTransitions(
      treeTransitions.value.includes("new")
        ? treeTransitions.value.filter((transition) => transition !== "new")
        : [...treeTransitions.value, "new"],
    );
  }

  if (type === "retries") {
    setTreeRetry(!treeRetry.value);
  }

  if (type === "retriesStatusChange") {
    setTreeRetriesStatusChange(!treeRetriesStatusChange.value);
  }
};

const isMetadataFilterActive = (type: keyof Statistic) => {
  if (type === "flaky") {
    return treeFlaky.value;
  }

  if (type === "new") {
    return treeTransitions.value.includes("new");
  }

  if (type === "retries") {
    return treeRetry.value;
  }

  if (type === "retriesStatusChange") {
    return treeRetriesStatusChange.value;
  }

  return false;
};

const hasActiveMetadataFilter = () =>
  treeFlaky.value || treeRetry.value || treeRetriesStatusChange.value || treeTransitions.value.includes("new");

export const MetadataSummary: FunctionalComponent<MetadataSummaryProps> = ({ stats, statusCounts }) => {
  const { t } = useI18n("statuses");
  const { t: testSummary } = useI18n("testSummary");

  const allTest = computed(() => ({
    title: testSummary("total"),
    type: "all",
    count: stats.total,
  }));

  const metaDataTests = metadataTestsTypes
    .map((type) => {
      // An active filter stays visible without matching tests, so that it can still be switched off
      if (type === "retriesStatusChange" && !stats[type] && !treeRetriesStatusChange.value) {
        return null;
      }

      const props = { title: testSummary(type), count: stats[type] || emptyMetadataCount, type: type };

      return (
        <div key={type}>
          <MetadataItem
            data-testid={`metadata-item-${type}`}
            props={props}
            renderComponent={MetadataWithIcon}
            onClick={() => applyMetadataFilter(type)}
            active={isMetadataFilterActive(type)}
          />
        </div>
      );
    })
    .filter(Boolean);

  const metadataStatuses = statusesList
    .map((status) => ({ status, value: statusCounts?.[status] ?? stats[status] }))
    .filter(({ value }) => value)
    .map(({ status, value }) => {
      const title = capitalize(t(status) ?? status ?? "");
      const props = {
        title,
        count: value,
        status,
      } as MetadataProps;

      return (
        <MetadataItem
          data-testid={`metadata-item-${status}`}
          key={status}
          props={props}
          renderComponent={MetadataTestType}
          onClick={() => setTreeStatus(treeStatus.value === status ? "total" : status)}
          active={treeStatus.value === status}
        />
      );
    });

  return (
    <div class={styles["report-metadata-summary"]}>
      <div className={styles["report-metadata-all-tests"]}>
        <MetadataItem
          data-testid="metadata-item-total"
          props={allTest.value}
          renderComponent={MetadataWithIcon}
          onClick={applyTotalFilter}
          active={treeStatus.value === "total" && !hasActiveMetadataFilter()}
        />
        {Boolean(metaDataTests.length) && <div className={styles["report-metadata-separator"]} />}
        {metaDataTests}
      </div>
      <div className={styles["report-metadata-status"]}>{metadataStatuses}</div>
    </div>
  );
};
