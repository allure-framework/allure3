import { type Locator, type Page } from "@playwright/test";

import { randomNumber } from "../utils/index.js";
import { CommonPage } from "./Common.js";

export class TreePage extends CommonPage {
  leafLocator: Locator;

  leafStatusPassedLocator: Locator;
  leafStatusFailedLocator: Locator;
  leafStatusSkippedLocator: Locator;
  leafStatusBrokenLocator: Locator;
  leafStatusUnknownLocator: Locator;

  leafTransitionNewLocator: Locator;
  leafTransitionFixedLocator: Locator;
  leafTransitionRegressedLocator: Locator;
  leafTransitionMalfunctionedLocator: Locator;

  leafTransitionTooltipLocator: Locator;

  sectionsLocator: Locator;
  treeContentLocator: Locator;
  searchLocator: Locator;
  searchClearLocator: Locator;

  metadataTotalLocator: Locator;
  metadataRetriesLocator: Locator;
  metadataRetriesStatusChangeLocator: Locator;
  metadataFlakyLocator: Locator;
  metadataPassedLocator: Locator;
  metadataFailedLocator: Locator;
  metadataSkippedLocator: Locator;
  metadataBrokenLocator: Locator;
  metadataUnknownLocator: Locator;
  metadataNewLocator: Locator;

  envSectionButtonLocator: Locator;
  envSectionContentLocator: Locator;

  filtersButtonLocator: Locator;
  filtersMenuLocator: Locator;

  retryFilterLocator: Locator;
  flakyFilterLocator: Locator;
  newFilterLocator: Locator;

  fixedFilterLocator: Locator;
  regressedFilterLocator: Locator;
  malfunctionedFilterLocator: Locator;

  acceptedFilterLocator: Locator;
  mutedFilterLocator: Locator;
  issueFilterLocator: Locator;
  noResolutionFilterLocator: Locator;
  resolutionFilterLocator: Locator;

  filterTooltipLocator: Locator;

  clearFiltersButtonLocator: Locator;

  constructor(readonly page: Page) {
    super(page);

    this.leafLocator = page.getByTestId("tree-leaf");

    this.leafStatusPassedLocator = page.getByTestId("tree-leaf-status-passed");
    this.leafStatusFailedLocator = page.getByTestId("tree-leaf-status-failed");
    this.leafStatusSkippedLocator = page.getByTestId("tree-leaf-status-skipped");
    this.leafStatusBrokenLocator = page.getByTestId("tree-leaf-status-broken");
    this.leafStatusUnknownLocator = page.getByTestId("tree-leaf-status-unknown");

    this.leafTransitionNewLocator = page.getByTestId("tree-leaf-transition-new");
    this.leafTransitionFixedLocator = page.getByTestId("tree-leaf-transition-fixed");
    this.leafTransitionRegressedLocator = page.getByTestId("tree-leaf-transition-regressed");
    this.leafTransitionMalfunctionedLocator = page.getByTestId("tree-leaf-transition-malfunctioned");

    this.leafTransitionTooltipLocator = page.getByTestId("tree-leaf-transition-tooltip");

    this.sectionsLocator = page.getByTestId("tree-section");
    this.treeContentLocator = page.getByTestId("tree-content");
    this.searchLocator = page.getByTestId("search-input");
    this.searchClearLocator = page.getByTestId("clear-button");

    this.metadataTotalLocator = page.getByTestId("metadata-item-total");
    this.metadataRetriesLocator = page.getByTestId("metadata-item-retries");
    this.metadataRetriesStatusChangeLocator = page.getByTestId("metadata-item-retriesStatusChange");
    this.metadataFlakyLocator = page.getByTestId("metadata-item-flaky");
    this.metadataPassedLocator = page.getByTestId("metadata-item-passed");
    this.metadataFailedLocator = page.getByTestId("metadata-item-failed");
    this.metadataBrokenLocator = page.getByTestId("metadata-item-broken");
    this.metadataSkippedLocator = page.getByTestId("metadata-item-skipped");
    this.metadataUnknownLocator = page.getByTestId("metadata-item-unknown");
    this.metadataNewLocator = page.getByTestId("metadata-item-new");

    this.envSectionContentLocator = page.getByTestId("tree-section-env-content");
    this.envSectionButtonLocator = page.getByTestId("tree-section-env-button");

    this.filtersButtonLocator = page.getByTestId("filters-button");
    this.filtersMenuLocator = page.getByTestId("filters-menu");

    this.retryFilterLocator = page.getByTestId("retry-filter");
    this.flakyFilterLocator = page.getByTestId("flaky-filter");
    this.newFilterLocator = page.getByTestId("new-filter");

    this.fixedFilterLocator = page.getByTestId("fixed-filter");
    this.regressedFilterLocator = page.getByTestId("regressed-filter");
    this.malfunctionedFilterLocator = page.getByTestId("malfunctioned-filter");

    this.acceptedFilterLocator = page.getByTestId("accepted-filter");
    this.mutedFilterLocator = page.getByTestId("muted-filter");
    this.issueFilterLocator = page.getByTestId("issue-filter");
    this.noResolutionFilterLocator = page.getByTestId("none-filter");
    this.resolutionFilterLocator = page.getByTestId("resolution-filter");

    this.filterTooltipLocator = page.locator('[data-testid="filter-tooltip"][data-visible="true"]');
    this.clearFiltersButtonLocator = page.getByRole("button", { name: "Clear filters" });
  }

  getNthLeafLocator(n: number) {
    return this.leafLocator.nth(n);
  }

  getNthLeafTitleLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-title");
  }

  getNthLeafOrderLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-order");
  }

  getNthLeafPassedStatusLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-status-passed");
  }

  getNthLeafFailedStatusLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-status-failed");
  }

  getNthLeafSkippedStatusLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-status-skipped");
  }

  getNthLeafBrokenStatusLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-status-broken");
  }

  getNthLeafUnknownStatusLocator(n: number) {
    return this.getNthLeafLocator(n).getByTestId("tree-leaf-status-unknown");
  }

  getNthSectionLocator(n: number) {
    return this.sectionsLocator.nth(n);
  }

  getNthSectionTitleLocator(n: number) {
    return this.getNthSectionLocator(n).getByTestId("tree-section-title");
  }

  getNthSectionSubtreeToggleLocator(n: number) {
    return this.getNthSectionLocator(n).getByTestId("tree-subtree-toggle");
  }

  getNthSectionContentLocator(n: number) {
    return this.getNthSectionLocator(n).locator("..").locator(':scope > [data-testid="tree-content"]');
  }

  async clickNthSectionSubtreeToggle(n: number) {
    const section = this.getNthSectionLocator(n);
    await section.hover();
    await this.getNthSectionSubtreeToggleLocator(n).click({ force: true });
  }

  async getSectionTitles() {
    const titlesCount = await this.sectionsLocator.count();
    const titles: string[] = [];

    for (let index = 0; index < titlesCount; index += 1) {
      titles.push((await this.getNthSectionTitleLocator(index).innerText()).trim());
    }

    return titles;
  }

  getLeafByTitle(title: string) {
    return this.leafLocator.filter({
      has: this.page.getByText(title, { exact: true }),
    });
  }

  getLeafResolutionAcceptedLocator(title: string) {
    return this.getLeafByTitle(title).getByTestId("tree-leaf-resolution-accepted");
  }

  getLeafResolutionMutedLocator(title: string) {
    return this.getLeafByTitle(title).getByTestId("tree-leaf-resolution-muted");
  }

  getLeafResolutionIssueLocator(title: string) {
    return this.getLeafByTitle(title).getByTestId("tree-leaf-resolution-issue");
  }

  async getMetadataValue(
    metadata: "total" | "retries" | "flaky" | "passed" | "failed" | "skipped" | "broken" | "unknown" | "new" = "total",
  ) {
    let baseLocator: Locator;

    switch (metadata) {
      case "total":
        baseLocator = this.metadataTotalLocator;
        break;
      case "retries":
        baseLocator = this.metadataRetriesLocator;
        break;
      case "flaky":
        baseLocator = this.metadataFlakyLocator;
        break;
      case "passed":
        baseLocator = this.metadataPassedLocator;
        break;
      case "failed":
        baseLocator = this.metadataFailedLocator;
        break;
      case "skipped":
        baseLocator = this.metadataSkippedLocator;
        break;
      case "broken":
        baseLocator = this.metadataBrokenLocator;
        break;
      case "unknown":
        baseLocator = this.metadataUnknownLocator;
        break;
      case "new":
        baseLocator = this.metadataNewLocator;
        break;
      default:
        throw new Error(`Unknown metadata: ${metadata as string}`);
    }

    try {
      return (await baseLocator.getByTestId("metadata-value").innerText({ timeout: 1000 })).trim();
    } catch {
      return undefined;
    }
  }

  async getMetadataValues() {
    return {
      total: await this.getMetadataValue("total"),
      retries: await this.getMetadataValue("retries"),
      flaky: await this.getMetadataValue("flaky"),
      new: await this.getMetadataValue("new"),
      passed: await this.getMetadataValue("passed"),
      failed: await this.getMetadataValue("failed"),
      skipped: await this.getMetadataValue("skipped"),
      broken: await this.getMetadataValue("broken"),
      unknown: await this.getMetadataValue("unknown"),
    };
  }

  async clickNthLeaf(n: number) {
    await this.leafLocator.nth(n).click();
  }

  async clickLeafByTitle(title: string) {
    await this.getLeafByTitle(title).nth(0).click();
  }

  private async waitForOpenedTestResult(expectedId?: string) {
    if (expectedId) {
      await this.page.waitForURL((url) => {
        const hash = url.hash || "";
        return hash === `#${expectedId}` || hash.startsWith(`#${expectedId}/`);
      });
    } else {
      await this.page.waitForURL((url) => /^#[^/]+(\/|$)/.test(url.hash || ""));
    }
    await this.page.getByTestId("test-result-info-title").waitFor({ state: "visible" });
  }

  async openTestResultByTitle(title: string) {
    const leaf = this.getLeafByTitle(title).first();
    const leafId = await leaf.getAttribute("id");
    await leaf.click();
    await this.waitForOpenedTestResult(leafId ?? undefined);
  }

  async openTestResultByNthLeaf(n: number) {
    const leaf = this.leafLocator.nth(n);
    const leafId = await leaf.getAttribute("id");
    await leaf.click();
    await this.waitForOpenedTestResult(leafId ?? undefined);
  }

  async clickRandomLeaf() {
    // wait before any leaf appear
    await this.leafLocator.nth(0).waitFor({ state: "visible" });

    const leavesCount = await this.leafLocator.count();

    if (leavesCount === 0) {
      throw new Error("No leaves found");
    }

    await this.leafLocator.nth(randomNumber(0, leavesCount - 1)).click();
  }

  async toggleNthSection(n: number) {
    await this.sectionsLocator.nth(n).getByTestId("tree-arrow").click();
  }

  async clickTreeTab(tab: string) {
    await this.page.getByTestId(`tab-${tab}`).click();
  }

  async searchTree(text: string) {
    await this.searchLocator.fill(text);
  }

  async searchClear() {
    await this.searchClearLocator.click();
  }

  async closeTooltip() {
    await this.resetHover();
  }

  async closeMenu() {
    await this.page.click("body", { force: true, position: { x: 0, y: 0 } });
  }

  async toggleRetryFilter() {
    await this.metadataRetriesLocator.click();
  }

  async toggleRetriesStatusChangeFilter() {
    await this.metadataRetriesStatusChangeLocator.click();
  }

  async toggleFlakyFilter() {
    await this.metadataFlakyLocator.click();
  }

  async toggleNewFilter() {
    await this.page.getByRole("button", { name: "Transition" }).click();

    await this.newFilterLocator.click();

    await this.closeMenu();
  }

  async toggleFixedFilter() {
    await this.page.getByRole("button", { name: "Transition" }).click();

    await this.fixedFilterLocator.click();

    await this.closeMenu();
  }

  async toggleRegressedFilter() {
    await this.page.getByRole("button", { name: "Transition" }).click();

    await this.regressedFilterLocator.click();

    await this.closeMenu();
  }

  async toggleMalfunctionedFilter() {
    await this.page.getByRole("button", { name: "Transition" }).click();

    await this.malfunctionedFilterLocator.click();

    await this.closeMenu();
  }

  async toggleAcceptedResolutionFilter() {
    await this.resolutionFilterLocator.click();

    await this.acceptedFilterLocator.click();

    await this.closeMenu();
  }

  async toggleMutedResolutionFilter() {
    await this.resolutionFilterLocator.click();

    await this.mutedFilterLocator.click();

    await this.closeMenu();
  }

  async toggleNoResolutionFilter() {
    await this.resolutionFilterLocator.click();

    await this.noResolutionFilterLocator.click();

    await this.closeMenu();
  }

  async clickClearFiltersButton() {
    await this.clearFiltersButtonLocator.click();
  }
}
