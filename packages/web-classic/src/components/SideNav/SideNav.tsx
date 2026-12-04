import {
  getReportOptions,
  readLocalStorage,
  themeStore,
  toggleUserTheme,
  writeLocalStorage,
} from "@allurereport/web-commons";
import { SvgIcon, Tag, Text, allureIcons } from "@allurereport/web-components";
import { ThemeButton } from "@allurereport/web-components/core";
import clsx from "clsx";
import { h } from "preact";
import { useState } from "preact/hooks";

import { LanguagePicker } from "@/components/LanguagePicker";
import { useI18n } from "@/stores";
import { activeTab } from "@/stores/router";
import { navigateTo } from "@/utils/navigate";

import type { ReportOptions } from "../../../types";
import { SideNavBrand } from "./SideNavBrand";
import { SideNavReportInfo } from "./SideNavReportInfo";

import * as styles from "./styles.scss";

type SideNavTab = {
  tabName: string;
  title: string;
  icon: keyof typeof allureIcons;
  active: boolean;
  comingSoon?: boolean;
};

const tabs: SideNavTab[] = [
  { tabName: "overview", title: "Overview", icon: "lineGeneralHomeLine", active: false },
  { tabName: "behaviors", title: "Behaviors", icon: "lineFilesClipboardCheck", active: false },
  { tabName: "categories", title: "Categories", icon: "lineFilesFile2", active: false },
  { tabName: "graphs", title: "Graphs", icon: "lineChartsBarChartSquare", active: false },
  { tabName: "packages", title: "Packages", icon: "lineDevDataflow3", active: false },
  { tabName: "suites", title: "Suites", icon: "lineFilesFolder", active: false },
  { tabName: "timeline", title: "Timeline", icon: "lineTimeClockStopwatch", active: false },
];
const SideNav = () => {
  const { t: controls } = useI18n("controls");
  const { t: nav } = useI18n("nav");
  const { overviewHref } = getReportOptions<ReportOptions>() ?? {};
  const [isCollapsed, setCollapsed] = useState(readLocalStorage("sidebarCollapsed") === "true");

  const toggleCollapsed = () => {
    writeLocalStorage("sidebarCollapsed", String(!isCollapsed));
    setCollapsed(!isCollapsed);
  };

  return (
    <div class={clsx(styles["side-nav"], isCollapsed && styles.collapsed)}>
      <SideNavBrand />
      {overviewHref && (
        <div className={styles.item} data-tooltip={controls("backToOverview")}>
          <a
            href={overviewHref}
            className={styles.link}
            aria-label={controls("backToOverview")}
            data-testid="overview-link"
          >
            <span className={styles.icon}>
              <SvgIcon id={allureIcons.lineGeneralHomeLine} />
            </span>
            <Text className={styles.text}>{controls("backToOverview")}</Text>
          </a>
        </div>
      )}
      <ul className={styles.menu}>
        {tabs?.map((tab) => {
          const isDisabled = Boolean(tab.comingSoon);

          return (
            <li
              className={styles.item}
              data-tooltip={isDisabled ? nav("comingSoon") : tab.title}
              data-ga4-event="tab_click"
              data-ga4-param-tab={tab.tabName}
              key={tab.tabName}
            >
              <a
                href={isDisabled ? undefined : `#${tab.tabName}`}
                aria-disabled={isDisabled || undefined}
                tabIndex={isDisabled ? -1 : undefined}
                className={clsx(styles.link, {
                  [styles["link-active"]]: !isDisabled && activeTab.value === tab.tabName,
                  [styles["link-disabled"]]: isDisabled,
                })}
                onClick={(event) => {
                  if (isDisabled) {
                    event.preventDefault();
                    return;
                  }
                  navigateTo(tab.tabName);
                }}
              >
                <span className={styles.icon}>
                  <SvgIcon id={allureIcons[tab.icon]} />
                </span>
                <Text className={styles.text}>{nav(tab.tabName)}</Text>
                {isDisabled ? (
                  <Tag className={styles.badge} skin="secondary">
                    {nav("comingSoon")}
                  </Tag>
                ) : null}
              </a>
            </li>
          );
        })}
      </ul>
      <div className={styles.strut} />
      <div className={styles.footer}>
        <div className={styles.controls}>
          <div className={styles["language-picker"]} data-tooltip="Language">
            <LanguagePicker />
          </div>
          <div className={styles["theme-button"]} data-tooltip={controls("theme")} data-testid="theme-button">
            <ThemeButton theme={themeStore.value.selected} toggleTheme={toggleUserTheme} />
          </div>
        </div>
        <SideNavReportInfo />
        <div className={styles.item} data-tooltip="Expand" data-ga4-event="expand_menu_click" onClick={toggleCollapsed}>
          <div className={styles.collapse}>
            <span className={styles["collapse-icon"]}>
              <SvgIcon id={allureIcons.lineArrowsChevronDown} />
            </span>
            <Text className={styles.text}>{controls("collapse")}</Text>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SideNav;
