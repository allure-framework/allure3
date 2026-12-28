import { capitalize } from "@allurereport/core-api";
import { IconButton, Link, SvgIcon, Text, TooltipWrapper, allureIcons } from "@allurereport/web-components/core";
import type { FunctionalComponent } from "preact";
import type { ReportTestResult } from "types";

import { useI18n } from "@/stores/locale";
import { navigateToTestResult } from "@/stores/router";
import { getTestResultTabForTestResultId } from "@/stores/testResultTabs";
import { getAttempts } from "@/utils/attempts";

import * as styles from "./styles.scss";

const openAttempt = (testResultId: string) =>
  navigateToTestResult({ testResultId, tab: getTestResultTabForTestResultId(testResultId) });

const AttemptArrow: FunctionalComponent<{ type: "prev" | "next"; testResultId?: string }> = ({
  type,
  testResultId,
}) => {
  const { t } = useI18n("controls");
  const label = t(type === "prev" ? "prevAttempt" : "nextAttempt");

  return (
    <TooltipWrapper tooltipText={label} isTriggerActive={Boolean(testResultId)}>
      <IconButton
        aria-label={label}
        data-testid={`test-result-attempt-${type}`}
        icon={allureIcons.lineArrowsChevronRight}
        size="s"
        style="ghost"
        className={styles[type]}
        isDisabled={!testResultId}
        onClick={() => testResultId && openAttempt(testResultId)}
      />
    </TooltipWrapper>
  );
};

/** Names the open attempt of a retried test and leads to the other ones. It has the same place on every attempt. */
export const TrAttemptBar: FunctionalComponent<{ testResult?: ReportTestResult }> = ({ testResult }) => {
  const { t } = useI18n("ui");
  const { t: statuses } = useI18n("statuses");
  const attempts = getAttempts(testResult);
  const index = attempts.findIndex((item) => item.testResult.id === testResult?.id);

  if (index === -1) {
    return null;
  }

  const final = attempts[0].testResult;
  const isFinal = index === 0;
  const position = t("attempt", { attempt: attempts[index].attempt, total: attempts.length });

  return (
    <div className={styles.bar} data-testid="test-result-attempt-bar">
      <div className={styles.switcher}>
        <AttemptArrow type="prev" testResultId={attempts[index + 1]?.testResult.id} />
        <Text type="ui" size="s" bold data-testid="test-result-attempt">
          {isFinal ? `${position} · ${t("attempt-final")}` : position}
        </Text>
        <AttemptArrow type="next" testResultId={attempts[index - 1]?.testResult.id} />
      </div>
      {!isFinal && (
        <Text type="ui" size="s">
          <Link onClick={() => openAttempt(final.id)}>
            <span data-testid="test-result-attempt-final">
              {`${t("final-result")}: ${capitalize(statuses(final.status) ?? final.status)}`}
            </span>
            <SvgIcon id={allureIcons.lineArrowsArrowLeft} size="s" className={styles.forward} />
          </Link>
        </Text>
      )}
    </div>
  );
};
