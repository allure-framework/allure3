import { type ResolutionCategory, type TestStatus, type TestStatusTransition } from "@allurereport/core-api";
import { buildFilterPredicate, setParams } from "@allurereport/web-commons";
import { epic, feature, label, story } from "allure-js-commons";
import type { ReportTreeLeaf } from "types";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { ResolutionFilterValue } from "../../../src/stores/treeFilters/constants.js";
import type { AwesomeFilterGroupSimple } from "../../../src/stores/treeFilters/model.js";
import {
  hasActiveTreeFilters,
  setTreeFilter,
  treeNonQueryFilters,
  treeQuickFilters,
} from "../../../src/stores/treeFilters/store.js";
import { isSeverityFilter, isTransitionFilter } from "../../../src/stores/treeFilters/utils.js";

const setSearch = (search: string) => {
  window.history.replaceState(null, "", `/${search}`);
  window.dispatchEvent(new Event("replaceState"));
};

beforeEach(async () => {
  await epic("coverage");
  await feature("filters");
  await story("store");
  await label("coverage", "filters");

  setSearch("");
});

const severityQuickFilter = () => {
  const filter = treeQuickFilters.value.find(isSeverityFilter);

  expect(filter).toBeDefined();

  return filter as AwesomeFilterGroupSimple;
};

const selectedSeverities = (group: AwesomeFilterGroupSimple) =>
  group.value.map((v) => (v.type === "field" && v.value.type === "string" ? v.value.value : undefined));

describe("stores > treeFilters > severity", () => {
  it("should always expose the severity quick filter", () => {
    expect(selectedSeverities(severityQuickFilter())).toEqual([]);
  });

  it("should read selected severities from the url", () => {
    setSearch("?severity=blocker&severity=none");

    expect(selectedSeverities(severityQuickFilter())).toEqual(["blocker", "none"]);
    expect(hasActiveTreeFilters.value).toBe(true);
  });

  it("should drop unknown severity values", () => {
    setSearch("?severity=urgent&severity=critical");

    expect(selectedSeverities(severityQuickFilter())).toEqual(["critical"]);
  });

  it("should not apply the severity filter when nothing is selected", () => {
    expect(treeNonQueryFilters.value.filter(isSeverityFilter)).toHaveLength(0);
    expect(hasActiveTreeFilters.value).toBe(false);
  });

  it("should apply the severity filter when values are selected", () => {
    setSearch("?severity=blocker");

    expect(treeNonQueryFilters.value.filter(isSeverityFilter)).toHaveLength(1);
  });

  it("should write the selected severities back to the url", () => {
    const group = severityQuickFilter();

    setTreeFilter({
      ...group,
      value: [
        {
          type: "field",
          value: { key: "severity", value: "minor", type: "string", strict: true },
          logicalOperator: "OR",
        },
      ],
    });

    expect(new URL(window.location.href).searchParams.getAll("severity")).toEqual(["minor"]);
    expect(selectedSeverities(severityQuickFilter())).toEqual(["minor"]);
  });

  describe("filter predicate", () => {
    const leaves: { nodeId: string; severity?: string }[] = [
      { nodeId: "1", severity: "blocker" },
      { nodeId: "2", severity: "critical" },
      { nodeId: "3", severity: "normal" },
      { nodeId: "4" },
    ];

    const matchingNodeIds = () => {
      const predicate = buildFilterPredicate(treeNonQueryFilters.value);

      return leaves.filter(predicate).map(({ nodeId }) => nodeId);
    };

    it("should match a single selected severity", () => {
      setSearch("?severity=blocker");

      expect(matchingNodeIds()).toEqual(["1"]);
    });

    it("should match any of the selected severities", () => {
      setSearch("?severity=blocker&severity=critical");

      expect(matchingNodeIds()).toEqual(["1", "2"]);
    });

    it("should match test results without a severity property", () => {
      setSearch("?severity=none");

      expect(matchingNodeIds()).toEqual(["4"]);
    });

    it("should match selected severities next to test results without a severity property", () => {
      setSearch("?severity=blocker&severity=none");

      expect(matchingNodeIds()).toEqual(["1", "4"]);
    });

    it("should combine the severity filter with other filters", () => {
      setSearch("?severity=blocker&severity=none&status=failed");

      const predicate = buildFilterPredicate(treeNonQueryFilters.value);
      const statusLeaves: { nodeId: string; severity?: string; status: string }[] = [
        { nodeId: "1", severity: "blocker", status: "failed", resolutionStatus: "none" },
        { nodeId: "2", severity: "blocker", status: "passed" },
        { nodeId: "3", status: "failed", resolutionStatus: "none" },
        { nodeId: "4", severity: "normal", status: "failed", resolutionStatus: "none" },
      ] as { nodeId: string; severity?: string; status: string; resolutionStatus?: string }[];

      expect(statusLeaves.filter(predicate).map(({ nodeId }) => nodeId)).toEqual(["1", "3"]);
    });
  });
});

describe("stores > treeFilters > transition", () => {
  const leaves = [
    { nodeId: "1", transition: "new" },
    { nodeId: "2", transition: "fixed" },
    { nodeId: "3", transition: "regressed" },
  ];

  const matchingNodeIds = () => {
    const predicate = buildFilterPredicate(treeNonQueryFilters.value);

    return leaves.filter(predicate).map(({ nodeId }) => nodeId);
  };

  it("should match a single selected transition", () => {
    setSearch("?transition=new");

    expect(matchingNodeIds()).toEqual(["1"]);
  });

  it("should match any of the selected transitions", () => {
    setSearch("?transition=new&transition=fixed");

    expect(treeNonQueryFilters.value.filter(isTransitionFilter)).toHaveLength(1);
    expect(matchingNodeIds()).toEqual(["1", "2"]);
  });
});

const leaf = (params: {
  status?: TestStatus;
  flaky?: boolean;
  retry?: boolean;
  retriesStatusChange?: boolean;
  resolution?: ResolutionCategory;
  resolutionStatus?: ResolutionFilterValue;
  resolutionState?: ReportTreeLeaf["resolutionState"];
  transition?: TestStatusTransition;
}) => ({
  nodeId: "node",
  id: "node",
  name: "test",
  duration: 1,
  groupOrder: 1,
  ...params,
});

const matchesActiveFilters = (testLeaf: ReturnType<typeof leaf>) =>
  buildFilterPredicate(treeNonQueryFilters.value)(testLeaf);

describe("stores > treeFilters > store", () => {
  it("should activate resolution category filters from URL params", () => {
    setParams({ key: "resolution", value: ["issue"] });

    expect(hasActiveTreeFilters.value).toBe(true);
    expect(matchesActiveFilters(leaf({ resolution: "issue", resolutionStatus: "issue" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ resolution: "muted", resolutionStatus: "muted" }))).toBe(false);
    expect(matchesActiveFilters(leaf({}))).toBe(false);
  });

  it("should activate no-resolution filters only for unresolved failures", () => {
    setParams({ key: "resolution", value: ["none"] });

    expect(hasActiveTreeFilters.value).toBe(true);
    expect(matchesActiveFilters(leaf({ status: "failed", resolutionStatus: "none" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ status: "broken", resolutionStatus: "none" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ status: "passed" }))).toBe(false);
    expect(matchesActiveFilters(leaf({ status: "failed", resolution: "issue", resolutionStatus: "issue" }))).toBe(
      false,
    );
  });

  it("should combine resolution category with status as AND", () => {
    setParams({ key: "resolution", value: ["issue"] }, { key: "status", value: "failed" });

    expect(matchesActiveFilters(leaf({ status: "failed", resolution: "issue", resolutionStatus: "issue" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ status: "passed", resolution: "issue", resolutionStatus: "issue" }))).toBe(
      false,
    );
    expect(matchesActiveFilters(leaf({ status: "failed" }))).toBe(false);
    expect(matchesActiveFilters(leaf({ status: "failed", resolutionStatus: "none" }))).toBe(false);
  });

  it("should combine the failed status with the no-resolution filter", () => {
    setParams({ key: "resolution", value: ["none"] }, { key: "status", value: "failed" });

    expect(matchesActiveFilters(leaf({ status: "failed", resolutionStatus: "none" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ status: "broken", resolutionStatus: "none" }))).toBe(false);
    expect(matchesActiveFilters(leaf({ status: "failed", resolution: "issue", resolutionStatus: "issue" }))).toBe(
      false,
    );
  });

  it("should exclude resolved failures from the failed status filter", () => {
    setParams({ key: "status", value: "failed" });

    expect(matchesActiveFilters(leaf({ status: "failed", resolutionStatus: "none" }))).toBe(true);
    expect(
      matchesActiveFilters(
        leaf({
          status: "failed",
          resolution: "muted",
          resolutionStatus: "muted",
          resolutionState: "outdated",
        }),
      ),
    ).toBe(true);
    expect(
      matchesActiveFilters(
        leaf({ status: "failed", resolution: "muted", resolutionStatus: "muted", resolutionState: "active" }),
      ),
    ).toBe(false);
    expect(matchesActiveFilters(leaf({ status: "failed", resolution: "issue", resolutionStatus: "issue" }))).toBe(
      false,
    );
    expect(matchesActiveFilters(leaf({ status: "broken", resolutionStatus: "none" }))).toBe(false);
  });

  it("should combine resolution category with retry filters as OR", () => {
    setParams({ key: "resolution", value: ["issue"] }, { key: "retry", value: "true" });

    expect(matchesActiveFilters(leaf({ resolution: "issue", resolutionStatus: "issue" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ retry: true, resolutionStatus: "none" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ retry: false, resolutionStatus: "none" }))).toBe(false);
  });

  it("should only match tests whose status changed on retry when that filter is active", () => {
    setParams({ key: "retriesStatusChange", value: "true" });

    expect(matchesActiveFilters(leaf({ retry: true, retriesStatusChange: true }))).toBe(true);
    expect(matchesActiveFilters(leaf({ retry: true, retriesStatusChange: false }))).toBe(false);
    expect(matchesActiveFilters(leaf({ retry: false }))).toBe(false);
  });

  it("should combine changed on retry and flaky filters as OR", () => {
    setParams({ key: "retriesStatusChange", value: "true" }, { key: "flaky", value: "true" });

    expect(matchesActiveFilters(leaf({ retriesStatusChange: true }))).toBe(true);
    expect(matchesActiveFilters(leaf({ flaky: true }))).toBe(true);
    expect(matchesActiveFilters(leaf({ retry: true }))).toBe(false);
  });

  it("should combine resolution category with flaky filters as OR", () => {
    setParams({ key: "resolution", value: ["issue"] }, { key: "flaky", value: "true" });

    expect(matchesActiveFilters(leaf({ resolution: "issue", resolutionStatus: "issue" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ flaky: true, resolutionStatus: "none" }))).toBe(true);
    expect(matchesActiveFilters(leaf({ flaky: false, resolutionStatus: "none" }))).toBe(false);
  });
});
