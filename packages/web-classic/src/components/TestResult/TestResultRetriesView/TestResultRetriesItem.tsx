import { formatDuration } from "@allurereport/core-api";
import { IconButton, Text, allureIcons } from "@allurereport/web-components";
import { clsx } from "clsx";
import { type FunctionalComponent } from "preact";
import { useState } from "preact/hooks";
import type { ReportRetry } from "types";

import { ArrowButton } from "@/components/ArrowButton";
import { TestResultError } from "@/components/TestResult/TestResultError";
import TreeItemIcon from "@/components/Tree/TreeItemIcon";
import { useI18n } from "@/stores";
import { navigateTo } from "@/utils/navigate";
import { timestampToDate } from "@/utils/time";

import * as styles from "@/components/TestResult/TestResultRetriesView/styles.scss";

export type TrRetriesItemProps = {
  testResultItem: ReportRetry;
  attempt: number;
  totalAttempts: number;
};

export const TestResultRetriesItem: FunctionalComponent<TrRetriesItemProps> = ({
  testResultItem,
  attempt,
  totalAttempts,
}) => {
  const { id, status, error, stop, duration, excluded } = testResultItem;
  const { message, trace } = error ?? {};
  const [isOpened, setIsOpen] = useState(false);
  const { t } = useI18n("ui");

  const retryTitlePrefix = t("attempt", { attempt, total: totalAttempts });
  const convertedStop = stop ? timestampToDate(stop) : undefined;
  const retryTitle = convertedStop ? `${retryTitlePrefix} – ${convertedStop}` : retryTitlePrefix;

  const formattedDuration = typeof duration === "number" ? formatDuration(duration) : undefined;
  const navigateUrl = `testresult/${id}`;

  return (
    <div data-testid="test-result-retries-item">
      <div
        className={clsx(styles["test-result-retries-item-header"], message && styles.expandable)}
        onClick={message ? () => setIsOpen(!isOpened) : undefined}
      >
        {Boolean(message) && <ArrowButton isOpened={isOpened} icon={allureIcons.lineArrowsChevronDown} />}
        <div className={styles["test-result-retries-item-wrap"]}>
          <TreeItemIcon status={status} className={styles["test-result-retries-item-status"]} />
          <div className={styles["test-result-retries-item-body"]}>
            <Text className={styles["test-result-retries-item-text"]}>{retryTitle}</Text>
            {Boolean(message) && (
              <Text
                tag={"div"}
                size={"s"}
                className={styles["test-result-retries-item-message"]}
                data-testid="test-result-retries-item-message"
              >
                {message}
              </Text>
            )}
          </div>
          <div className={styles["test-result-retries-item-info"]}>
            {Boolean(formattedDuration) && (
              <Text type="ui" size={"s"} className={styles["item-time"]}>
                {formattedDuration}
              </Text>
            )}
            {!excluded && (
              <IconButton
                aria-label={retryTitlePrefix}
                icon={allureIcons.lineGeneralLinkExternal}
                style={"ghost"}
                size={"s"}
                className={styles["test-result-retries-item-link"]}
                onClick={(e: MouseEvent) => {
                  e.stopPropagation();
                  navigateTo(navigateUrl);
                }}
              />
            )}
          </div>
        </div>
      </div>
      {isOpened && message && (
        <div className={styles["test-result-retries-item-content"]}>
          <TestResultError message={message} trace={trace ?? ""} />
        </div>
      )}
    </div>
  );
};
