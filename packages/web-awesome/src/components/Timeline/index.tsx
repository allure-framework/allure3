import type { TimelineTest } from "@allurereport/core-api";
import { Loadable, PageLoader, Widget } from "@allurereport/web-components/core";
import { Grid, GridItem } from "@allurereport/web-components/Grid";
import { Timeline as AllureTimeline } from "@allurereport/web-components/Timeline";
import { computed } from "@preact/signals";
import { useEffect, useMemo } from "preact/hooks";

import { useI18n } from "@/stores";
import { currentEnvironment, environmentNameById } from "@/stores/env";
import type { TimlineTr } from "@/stores/timeline";
import { fetchTimelineData, timelineStore } from "@/stores/timeline";

import * as styles from "./styles.scss";

const getTestResultHref = (id: string) => new URL(`#${id}`, window.location.href).href;

const getHosts = (tests: TimlineTr[]) => [...new Set(tests.map((test) => test.host))];

const filterTestsByHost = (tests: TimlineTr[], host: string) => tests.filter((test) => test.host === host);

const matchesSelectedEnvironment = (test: TimelineTest, environmentId: string) => {
  if (test.environmentName !== undefined) {
    return test.environment === environmentId;
  }

  return test.environment === environmentNameById(environmentId);
};

const currentTimelineData = computed(() => {
  const tests = timelineStore.value.data ?? [];
  if (!tests.length) {
    return [];
  }

  if (currentEnvironment.value) {
    const environmentId = currentEnvironment.value;
    const testsToEnv = tests.flatMap((item): TimlineTr[] => {
      if (!item.fixture) {
        return matchesSelectedEnvironment(item, environmentId) ? [item] : [];
      }

      const owners = item.fixture.owners.filter((owner) => owner.environment === environmentId);

      if (!owners.length) {
        return [];
      }

      const location = item.fixture.locationsByEnvironment?.[environmentId];

      return [
        {
          ...item,
          host: location?.host ?? item.host,
          thread: location?.thread ?? item.thread,
          fixture: { ...item.fixture, lane: location?.lane ?? item.fixture.lane, owners },
        },
      ];
    });
    const hostsByEnv = getHosts(testsToEnv);

    return hostsByEnv.map((host) => ({
      data: filterTestsByHost(testsToEnv, host),
      host,
    }));
  }

  const hosts = getHosts(tests);

  return hosts.map((host) => ({
    data: filterTestsByHost(tests, host),
    host,
  }));
});

export const Timeline = () => {
  const { t } = useI18n("timeline");

  useEffect(() => {
    fetchTimelineData();
  }, []);

  const translations = useMemo(
    () => ({
      empty: t("empty"),
      fixtureLabels: { before: t("execution:setup"), after: t("execution:teardown"), unknown: t("statuses:unknown") },
      selected: (props: { count: number; percentage: string; minDuration: string; maxDuration: string }) =>
        t("selected", {
          count: props.count,
          percentage: props.percentage,
          minDuration: props.minDuration,
          maxDuration: props.maxDuration,
        }),
    }),
    [t],
  );

  return (
    <Loadable
      source={timelineStore}
      renderLoader={() => <PageLoader />}
      renderData={() => {
        if (currentTimelineData.value.length === 0) {
          return (
            <div className={styles.overview}>
              <Grid kind="swap" className={styles["overview-grid"]}>
                <GridItem className={styles["overview-grid-item"]}>
                  <Widget>
                    <div className={styles.empty}>{t("empty")}</div>
                  </Widget>
                </GridItem>
              </Grid>
            </div>
          );
        }

        return (
          <div className={styles.overview}>
            <Grid kind="swap" className={styles["overview-grid"]}>
              {currentTimelineData.value.map(({ data, host }) => (
                <GridItem key={host} className={styles["overview-grid-item"]}>
                  <Widget title={t("host", { host: host || t("statuses:unknown") })}>
                    {data.length > 0 && (
                      <AllureTimeline
                        data={data}
                        dataId={host}
                        width={100}
                        translations={translations}
                        getTestResultHref={getTestResultHref}
                      />
                    )}
                    {data.length === 0 && <div className={styles.empty}>{t("empty_host", { host })}</div>}
                  </Widget>
                </GridItem>
              ))}
            </Grid>
          </div>
        );
      }}
    />
  );
};
