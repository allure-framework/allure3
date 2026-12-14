import { capitalize, statusesList } from "@allurereport/core-api";
import { Counter, Loadable } from "@allurereport/web-components/core";

import { reportStatsStore, statsByEnvStore } from "@/stores";
import { currentEnvironment } from "@/stores/env";
import { useI18n } from "@/stores/locale";
import { currentResultSummary } from "@/stores/tree";
import { treeStatus } from "@/stores/treeFilters/store";

import { ReportTab, ReportTabsList } from "../ReportTabs";
import { TreeList } from "../Tree";
import { CollapseAll } from "./CollapseAll";
import { HeaderActions } from "./HeaderActions";
import { SortBy } from "./SortBy";

import * as styles from "./styles.scss";

const ALL_TAB = "total";

const Header = () => {
  const { t } = useI18n("statuses");

  return (
    <header className={styles.header} data-tree-sticky-header>
      <HeaderActions />
      <div className={styles.headerRow}>
        <ReportTabsList>
          <Loadable
            source={statsByEnvStore}
            renderData={(stats) => {
              const envId = currentEnvironment.value;
              const currentEnv = stats[envId] || reportStatsStore.value.data;
              const statusTabCounts = currentResultSummary.value?.statusCounts ?? currentEnv;
              const allStatuses = statusesList
                .filter((status) => statusTabCounts[status] || status === treeStatus.value)
                .map((status) => (
                  <ReportTab data-testid={`tab-${status}`} key={status} id={status}>
                    {capitalize(t(status) ?? status)}{" "}
                    <Counter count={statusTabCounts[status] ?? 0} size="s" status={status} />
                  </ReportTab>
                ));

              return (
                <>
                  <ReportTab data-testid="tab-all" id={ALL_TAB}>
                    {capitalize(t("total"))} <Counter count={currentEnv?.total ?? 0} size="s" />
                  </ReportTab>
                  {allStatuses}
                </>
              );
            }}
          />
        </ReportTabsList>
        <div className={styles.headerRowActions}>
          <SortBy />
          <CollapseAll />
        </div>
      </div>
    </header>
  );
};

const Body = () => {
  return (
    <div className={styles.body} data-tree-body>
      <TreeList />
    </div>
  );
};

export const ReportBody = () => {
  return (
    <section>
      <Header />
      <Body />
    </section>
  );
};
