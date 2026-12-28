import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { AwesomeFilter, AwesomeFilterGroupSimple, Filters } from "../../../src/stores/treeFilters/model.js";
import {
  constructFilterParams,
  hasActiveFilters,
  isSeverityFilter,
  toSeverityPredicateFilter,
  validateSeverity,
} from "../../../src/stores/treeFilters/utils.js";

beforeEach(async () => {
  await epic("coverage");
  await feature("filters");
  await story("utils");
  await label("coverage", "filters");
});

describe("stores > treeFilters > utils", () => {
  describe("hasActiveFilters", () => {
    const defaultFilters: Filters = {};

    it("should return false when no filters are active", () => {
      expect(hasActiveFilters(defaultFilters)).toBe(false);
    });

    it.each<[Partial<Filters>, string]>([
      [{ query: "login" }, "query"],
      [{ status: "failed" }, "status"],
      [{ flaky: true }, "flaky"],
      [{ retry: true }, "retry"],
      [{ retriesStatusChange: true }, "retriesStatusChange"],
      [{ resolution: ["issue"] }, "resolution"],
      [{ transition: ["new"] }, "transition"],
      [{ tags: ["smoke"] }, "tags"],
      [{ categories: ["Product Bug"] }, "categories"],
      [{ severity: ["blocker"] }, "severity"],
      [{ severity: ["none"] }, "severity"],
    ])("should return true when %s filter is active", (filters) => {
      expect(hasActiveFilters({ ...defaultFilters, ...filters })).toBe(true);
    });

    it("should ignore blank query values", () => {
      expect(hasActiveFilters({ query: "   " })).toBe(false);
    });

    it("should ignore empty array filters", () => {
      expect(
        hasActiveFilters({
          transition: [],
          resolution: [],
          tags: [],
          categories: [],
          severity: [],
        }),
      ).toBe(false);
    });
  });

  describe("validateSeverity", () => {
    it.each(["blocker", "critical", "normal", "minor", "trivial", "none"])(
      "should accept the known severity value %s",
      (severity) => {
        expect(validateSeverity(severity)).toBe(true);
      },
    );

    it.each(["", "urgent", "Blocker", "NONE"])("should reject the unknown severity value %s", (severity) => {
      expect(validateSeverity(severity)).toBe(false);
    });
  });

  describe("isSeverityFilter", () => {
    const severityFilter: AwesomeFilter = {
      type: "group",
      logicalOperator: "AND",
      fieldKey: "severity",
      value: [
        {
          type: "field",
          value: { key: "severity", value: "blocker", type: "string", strict: true },
          logicalOperator: "OR",
        },
      ],
    };

    it("should detect the severity filter group", () => {
      expect(isSeverityFilter(severityFilter)).toBe(true);
    });

    it("should not detect other filter groups", () => {
      expect(isSeverityFilter({ ...severityFilter, fieldKey: "transition" })).toBe(false);
    });

    it("should not detect plain field filters", () => {
      expect(
        isSeverityFilter({
          type: "field",
          logicalOperator: "AND",
          value: { key: "severity", value: "blocker", type: "string", strict: true },
        }),
      ).toBe(false);
    });
  });

  describe("toSeverityPredicateFilter", () => {
    const severityGroup = (...severities: string[]): AwesomeFilterGroupSimple => ({
      type: "group",
      logicalOperator: "AND",
      fieldKey: "severity",
      value: severities.map((severity) => ({
        type: "field",
        logicalOperator: "OR",
        value: { key: "severity", value: severity, type: "string", strict: true },
      })),
    });

    it("should keep the assigned severities as they are", () => {
      const group = severityGroup("blocker", "minor");

      expect(toSeverityPredicateFilter(group)).toEqual(group);
    });

    it("should match the missing property for the no severity option", () => {
      expect(toSeverityPredicateFilter(severityGroup("none"))).toEqual({
        type: "group",
        logicalOperator: "AND",
        fieldKey: "severity",
        value: [
          {
            type: "field",
            logicalOperator: "OR",
            value: { key: "severity", value: null, type: "null" },
          },
        ],
      });
    });

    it("should convert only the no severity option of a mixed selection", () => {
      const { value } = toSeverityPredicateFilter(severityGroup("blocker", "none"));

      expect(value.map((filter) => filter.value)).toEqual([
        { key: "severity", value: "blocker", type: "string", strict: true },
        { key: "severity", value: null, type: "null" },
      ]);
    });
  });

  describe("constructFilterParams", () => {
    it("should serialize severity values", () => {
      const params = constructFilterParams({ severity: ["blocker", "none"] });

      expect(params.getAll("severity")).toEqual(["blocker", "none"]);
    });

    it("should write resolution category filter params", () => {
      const params = constructFilterParams({ resolution: ["issue", "muted"] });

      expect(params.getAll("resolution")).toEqual(["issue", "muted"]);
    });
  });
});
