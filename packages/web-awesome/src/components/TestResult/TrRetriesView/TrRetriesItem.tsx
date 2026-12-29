import { formatDuration } from "@allurereport/core-api";
import { hasErrorDiff } from "@allurereport/web-commons";
import {
  ArrowButton,
  IconButton,
  Tag,
  Text,
  TooltipWrapper,
  TreeItemIcon,
  allureIcons,
} from "@allurereport/web-components/core";
import type { FunctionalComponent } from "preact";
import { useState } from "preact/hooks";
import type { ReportRetry } from "types";

import { TrError } from "@/components/TestResult/TrError";
import { useI18n } from "@/stores/locale";
import { navigateToTestResult } from "@/stores/router";
import { timestampToDate } from "@/utils/time";

import * as styles from "@/components/TestResult/TrRetriesView/styles.scss";

export type TrRetriesItemProps = {
  testResultItem: ReportRetry;
  attempt: number;
  isFinal?: boolean;
  isCurrent?: boolean;
};

export const TrRetriesItem: FunctionalComponent<TrRetriesItemProps> = ({
  testResultItem,
  attempt,
  isFinal = false,
  isCurrent = false,
}) => {
  const { id, status, error, stop, duration, excluded } = testResultItem;
  const [isOpened, setIsOpen] = useState(false);

  const { t } = useI18n("ui");
  const { t: controls } = useI18n("controls");

  const retryTitlePrefix = t("attempt-number", { attempt });
  const convertedStop = stop ? timestampToDate(stop) : undefined;
  const retryTitle = convertedStop ? `${retryTitlePrefix} – ${convertedStop}` : retryTitlePrefix;

  const formattedDuration = typeof duration === "number" ? formatDuration(duration) : undefined;
  const errorPreview = getErrorPreview(error, controls("comparison"));
  const hasErrorDetails = Boolean(errorPreview);

  return (
    <div data-testid="test-result-retries-item" aria-current={isCurrent || undefined}>
      <div
        className={styles["test-result-retries-item-header"]}
        data-expandable={hasErrorDetails || undefined}
        onClick={() => setIsOpen(!isOpened)}
      >
        {hasErrorDetails ? (
          <ArrowButton
            data-testid="test-result-retries-item-arrow-button"
            isOpened={isOpened}
            icon={allureIcons.lineArrowsChevronDown}
          />
        ) : (
          <span
            data-testid="test-result-retries-item-arrow-placeholder"
            className={styles["test-result-retries-item-arrow-placeholder"]}
          />
        )}
        <div className={styles["test-result-retries-item-wrap"]}>
          <TreeItemIcon status={status} className={styles["test-result-retries-item-status"]} />
          <div className={styles["test-result-retries-item-title"]}>
            <Text data-testid="test-result-retries-item-text">{retryTitle}</Text>
            {isFinal && <Tag>{t("attempt-final")}</Tag>}
          </div>
          {errorPreview && (
            <Text
              data-testid="test-result-retries-item-error-preview"
              type="ui"
              size="s"
              className={styles["test-result-retries-item-error-preview"]}
            >
              {errorPreview}
            </Text>
          )}
          <div className={styles["test-result-retries-item-info"]}>
            {Boolean(formattedDuration) && (
              <Text type="ui" size={"s"} className={styles["item-time"]}>
                {formattedDuration}
              </Text>
            )}
            {isCurrent || excluded ? (
              <span className={styles["test-result-retries-item-link-placeholder"]} />
            ) : (
              <TooltipWrapper tooltipText={controls("openAttempt")}>
                <IconButton
                  aria-label={controls("openAttempt")}
                  icon={allureIcons.lineArrowsArrowLeft}
                  style={"ghost"}
                  size={"s"}
                  className={styles["test-result-retries-item-link"]}
                  data-testid="test-result-retries-item-open-button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigateToTestResult({ testResultId: id });
                  }}
                />
              </TooltipWrapper>
            )}
          </div>
        </div>
      </div>
      {isOpened && hasErrorDetails && (
        <div className={styles["test-result-retries-item-content"]}>
          <TrError {...(error ?? {})} status={status} />
        </div>
      )}
    </div>
  );
};

const getErrorPreview = (error: ReportRetry["error"], diffPreview: string) => {
  const message = error?.message?.trim();
  if (message) return message;

  const tracePreview = error?.trace
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (tracePreview) return tracePreview;

  if (hasErrorDiff(error)) return diffPreview;
};
