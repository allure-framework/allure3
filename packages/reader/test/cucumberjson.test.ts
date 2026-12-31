/* eslint @typescript-eslint/unbound-method: 0, max-lines: 0 */
import { BufferResultFile } from "@allurereport/reader-api";
import { epic, feature, label, story } from "allure-js-commons";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { cucumberjson } from "../src/index.js";
import { mockVisitor, readResourceAsResultFile, readResults } from "./utils.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

beforeEach(async () => {
  await epic("coverage");
  await feature("reading");
  await story("cucumberjson");
  await label("coverage", "reading");
});

describe("cucumberjson reader", () => {
  it("should ignore a file with no .json extension", async () => {
    const resultFile = await readResourceAsResultFile("cucumberjsondata/reference/names/wellDefined.json", "cucumber");

    expect(cucumberjson.matches!(resultFile)).toBe(false);
  });

  describe("examples", () => {
    const readNames = async (elements: Record<string, unknown>[]) => {
      const visitor = mockVisitor();
      const content = JSON.stringify([{ keyword: "Feature", uri: "orders.feature", elements }]);
      const accepted = await cucumberjson.read(visitor, new BufferResultFile(Buffer.from(content), "cucumber.json"));
      expect(accepted).toBe(true);
      expect(visitor.visitTestResult.mock.calls).toHaveLength(elements.length);
      return visitor.visitTestResult.mock.calls.map(([result]) => result.fullName);
    };

    const exampleSteps = [{ line: 3, arguments: [], name: "pay" }, { keyword: "After" }];
    it.each([
      { keyword: "Scenario Outline", steps: [] },
      { keyword: "Scenario Template", steps: [] },
      { keyword: "Scenario", steps: exampleSteps },
      { keyword: "Example", steps: exampleSteps },
    ])("keeps $keyword examples distinct even in separate files", async ({ keyword, steps }) => {
      const row = { name: "payment", id: "orders;payment", keyword, type: "scenario", steps };
      const first = { ...row, line: 6 };
      const second = { ...row, line: 7 };
      const names = await readNames([first, second]);

      expect(new Set(names).size).toBe(2);
      expect(await readNames([second])).toEqual([names[1]]);
      expect(await readNames([second, first])).toEqual([names[1], names[0]]);
    });

    it("keeps Cucumber-JVM Scenario examples distinct without step arguments", async () => {
      const row = (line: number) => ({
        keyword: "Scenario",
        type: "scenario",
        name: "payment",
        id: `orders;payment;;${line - 6}`,
        line,
        steps: [{ line: 5, name: "pay" }],
      });
      const names = await readNames([row(8), row(9), row(10)]);

      expect(new Set(names).size).toBe(3);
      expect(await readNames([row(9)])).toEqual([names[1]]);
    });

    it("does not mistake a background step for an example", async () => {
      const steps = [
        { line: 3, arguments: [] },
        { line: 5, arguments: [] },
      ];
      const scenario = { name: "payment", keyword: "Scenario", type: "scenario", line: 4, steps };

      expect(await readNames([scenario])).toEqual(["orders.feature#payment"]);
    });

    it("uses the example identifier when the formatter omits the source line", async () => {
      const row = { name: "payment", keyword: "Scenario Outline", type: "scenario" };
      const names = await readNames([
        { ...row, id: "orders;payment;cash;2" },
        { ...row, id: "orders;payment;card;2" },
        { ...row, id: "orders;payment;cash;3" },
      ]);

      expect(new Set(names).size).toBe(3);
      expect(await readNames([{ ...row, id: "orders;payment;cash;2" }])).toEqual([names[0]]);
    });

    it.each([
      { keyword: "Scenario", line: 6 },
      { keyword: "Scenario", line: 6, steps: [{ line: 7 }] },
      { keyword: "Scenario Outline" },
      { keyword: "Scenario Outline", line: 0 },
    ])("preserves the original full name without a reliable example key: %j", async (input) => {
      const row = { name: "payment", id: "orders;payment", type: "scenario", ...input };
      expect(await readNames([row])).toEqual(["orders.feature#payment"]);
    });
  });

  // As implemented in https://github.com/cucumber/cucumber-ruby or https://github.com/cucumber/json-formatter (which
  // uses cucumber-ruby as the reference for its tests).
  describe("reference", () => {
    it("should read scenarios from every feature in the file", async () => {
      const visitor = await readResults(cucumberjson, {
        "cucumberjsondata/reference/multipleFeatures.json": "cucumber.json",
      });

      expect(visitor.visitTestResult.mock.calls.map(([result]) => result.fullName)).toEqual([
        "features/login.feature#Sign in",
        "features/cart.feature#Add an item",
      ]);
    });

    describe("names", () => {
      it("should parse names", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/wellDefined.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          name: "Passed test",
          fullName: "features/foo.feature#Passed test",
          labels: [{ name: "feature", value: "Foo" }],
        });
      });

      it("should handle missing scenario name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/scenarioNameMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          name: "The scenario's name is not defined",
          fullName: "features/foo.feature#foo;passed-test",
        });
      });

      it("should handle an ill-formed scenario name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/scenarioNameInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          name: "The scenario's name is not defined",
          fullName: "features/foo.feature#foo;passed-test",
        });
      });

      it("should generate random fullName if scenario name and id are missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/scenarioNameIdMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          name: "The scenario's name is not defined",
          fullName: expect.stringMatching(UUID_PATTERN),
        });
      });

      it("should generate random fullName if scenario name and id are ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/scenarioNameIdInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          name: "The scenario's name is not defined",
          fullName: expect.stringMatching(UUID_PATTERN),
        });
      });

      it("should not add a feature label if the feature's name is missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureNameMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          labels: [],
        });
      });

      it("should not add a feature label if the feature's name is ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureNameInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          labels: [],
        });
      });

      it("should not add a feature label if the feature's name is empty", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureNameEmpty.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          labels: [],
        });
      });

      it("should use feature name if the uri is missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "Foo#Passed test",
        });
      });

      it("should use feature name if the uri is ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "Foo#Passed test",
        });
      });

      it("should handle missing feature uri and scenario name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriScenarioNameMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "Foo#foo;passed-test",
        });
      });

      it("should use feature id if uri and name are missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriNameMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "foo#Passed test",
        });
      });

      it("should handle missing feature uri and name, and scenario name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriNameScenarioNameMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "foo#foo;passed-test",
        });
      });

      it("should set fullName to scenario id if feature uri, name, and id are missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriNameIdMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "foo;passed-test",
        });
      });

      it("should set fullName to scenario id if feature uri and name are missing and id is ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriNameMissingIdInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "foo;passed-test",
        });
      });

      it("should set fullName to scenario name if no other id exists", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/scenarioNameOnly.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "Passed test",
        });
      });

      it("should handle empty feature uri", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriEmpty.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "Foo#Passed test",
        });
      });

      it("should handle empty feature uri and name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriNameEmpty.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "foo#Passed test",
        });
      });

      it("should handle empty scenario name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/scenarioNameEmpty.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "features/foo.feature#foo;passed-test",
        });
      });

      it("should handle empty feature uri, name, and id and empty scenario id", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/names/featureUriNameIdScenarioIdEmpty.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          fullName: "Passed test",
        });
      });
    });

    describe("step names", () => {
      it("should join the keyword with the name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/wellDefined.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "Then pass" }],
        });
      });

      it("should ignore a missing keyword", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/keywordMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "pass" }],
        });
      });

      it("should ignore the ill-formed keyword", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/keywordInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "pass" }],
        });
      });

      it("should use a placeholder if the name is missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/nameMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "Then <the step's name is not defined>" }],
        });
      });

      it("should use a placeholder if the name is ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/nameInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "Then <the step's name is not defined>" }],
        });
      });

      it("should use a placeholder if both the name and the keyword are missing", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/nameKeywordMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "The step's name is not defined" }],
        });
      });

      it("should trim the name and the keyword", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepNames/nameKeywordWithWhitespaces.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "Then pass" }],
        });
      });
    });

    describe("step statuses", () => {
      it("should parse a passed step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/passed.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "passed",
            },
          ],
        });
      });

      it("should parse a failed step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/failed.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "failed",
              message: "The step failed",
            },
          ],
        });
      });

      it("should parse an unknown step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/unknown.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "unknown",
              message: "The result of the step is unknown",
            },
          ],
        });
      });

      it("should parse a skipped step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/skipped.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "skipped",
              message: "The step was skipped because the previous step hadn't passed",
            },
          ],
        });
      });

      it("should parse a pending step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/pending.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "skipped",
              message: "The step signalled pending during execution",
            },
          ],
        });
      });

      it("should parse an undefined step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/undefined.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "broken",
              message: "The step didn't match any definition",
            },
          ],
        });
      });

      it("should parse an ambiguous step", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/ambiguous.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "broken",
              message: "The step matched more than one definition",
            },
          ],
        });
      });

      it("should treat a step with a missing result as unknown", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/missingResult.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "unknown",
              message: "The result of the step is unknown",
            },
          ],
        });
      });

      it("should treat a step with a missing status as unknown", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/missingStatus.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "unknown",
              message: "The result of the step is unknown",
            },
          ],
        });
      });

      it("should treat an invalid step status as unknown", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/stepStatuses/invalidStatus.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [
            {
              status: "unknown",
              message: "The result of the step is unknown",
            },
          ],
        });
      });
    });

    describe("test statuses", () => {
      it("should parse a scenario with no steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/noSteps.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "unknown",
          message: "Step results are missing",
        });
      });

      it("should parse a failed scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/failed.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "failed",
          message: "The step 'Then fail' failed",
        });
      });

      it("should parse an undefined scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/undefined.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "broken",
          message: "The step 'Then undefined' didn't match any definition",
        });
      });

      it("should parse an ambiguous scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/ambiguous.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "broken",
          message: "The step 'Then ambiguous' matched more than one definition",
        });
      });

      it("should parse an unknown scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/unknown.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "unknown",
          message: "The result of the step 'Then unknown' is unknown",
        });
      });

      it("should parse a pending scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/pending.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "skipped",
          message: "The step 'Then pend' signalled pending during execution",
        });
      });

      it("should parse a skipped scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/skipped.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "skipped",
          message: "One or more steps of the scenario were skipped",
        });
      });

      it("should parse a passed scenario with multiple steps", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/passed.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test.message).toBeUndefined();
        expect(test).toMatchObject({
          status: "passed",
        });
      });

      it("should parse a scenario with a step that has no result", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/noStepResult.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "unknown",
          message: "The result of the step 'Then unknown' is unknown",
        });
      });

      it("should parse a scenario with a step that has no status", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/noStepStatus.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "unknown",
          message: "The result of the step 'Then unknown' is unknown",
        });
      });

      it("should parse a scenario with a step that has an invalid status", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/scenarioStatuses/invalidStepStatus.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          status: "unknown",
          message: "The result of the step 'Then unknown' is unknown",
        });
      });
    });

    describe("traces", () => {
      it("should set trace from error_message", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/traces/failed.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          message: "The step 'Then fail' failed",
          trace: "Lorem Ipsum",
          steps: [
            {
              message: "The step failed",
              trace: "Lorem Ipsum",
            },
          ],
        });
      });

      it("should not set passed step trace at test level", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/traces/passed.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              message: "The step passed",
              trace: "Lorem Ipsum",
            },
          ],
        });
        expect(test).not.toHaveProperty("message");
        expect(test).not.toHaveProperty("trace");
      });
    });

    // The reference implementation sets durations in ns
    describe("durations", () => {
      it("should round down a remainder less than 0.5 ms", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/roundDown.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              duration: 12,
            },
          ],
        });
      });

      it("should round up a remainder greater than or equal to 0.5 ms", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/roundUp.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              duration: 13,
            },
          ],
        });
      });

      it("should sum durations of steps at the test level", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/allDefined.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          duration: 25,
        });
      });

      it("should convert durations from strings", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/strings.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          duration: 25,
          steps: [{ duration: 12 }, { duration: 12 }],
        });
      });

      it("should ignore steps with no durations when calculating the test's duration", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/oneMissing.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          duration: 25,
        });
      });

      it("should ignore steps with ill-formed durations when calculating the test's duration", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/oneInvalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          duration: 25,
        });
      });

      it("should leave durations undefined if they aren't present", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/durations/noneDefined.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test.duration).toBeUndefined();
        expect(test).toMatchObject({
          steps: [
            expect.not.objectContaining({ duration: expect.anything() }),
            expect.not.objectContaining({ duration: expect.anything() }),
            expect.not.objectContaining({ duration: expect.anything() }),
          ],
        });
      });
    });

    describe("descriptions", () => {
      it("should parse a scenario's description", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/descriptions/valid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test.description).toEqual("Lorem Ipsum");
      });

      it("should ignore an invalid description of a scenario", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/descriptions/invalid.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test.description).toBeUndefined();
      });
    });

    describe("step arguments", () => {
      describe("doc strings", () => {
        it("should parse a step's doc string", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/missingContentType.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual("Lorem Ipsum");
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Description",
                    contentType: "text/markdown", // it's markdown by default
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should ignore a step's doc string with a missing value", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/missingValue.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore a step's doc string with an ill-formed value", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/valueInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore a step's empty doc string", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/emptyValue.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore a step's whitespace-only doc string", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/whitespaceOnlyValue.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should parse a step's doc string with an empty content type", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/emptyContentType.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual("Lorem Ipsum");
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Description",
                    contentType: "text/markdown", // fallback to markdown
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should parse a step's doc string with an ill-formed content type", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/contentTypeInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual("Lorem Ipsum");
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Description",
                    contentType: "text/markdown", // fallback to markdown
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should parse a step's doc string with a content type", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/docstrings/explicitContentType.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"Lorem Ipsum"');
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Description",
                    contentType: "application/json",
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });
      });

      describe("data tables", () => {
        it("should parse a step's data table", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/wellDefined.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"\r\n"val1","val2"');
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Data",
                    contentType: "text/csv",
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should escape quotes", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/quotes.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"\r\n"va""l1","""val2"""');
        });

        it("should ignore the ill-formed rows property", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/rowsInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).not.toHaveBeenCalled();
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore an ill-formed row", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/rowInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"');
        });

        it("should ignore a row with no cells property", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/cellsMissing.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"');
        });

        it("should ignore a row with the ill-formed cells property", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/cellsInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"');
        });

        it("should treat an ill-formed cell as an empty string", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/reference/dataTables/cellInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"\r\n"val1",""');
        });
      });
    });

    describe("embeddings", () => {
      it("should parse an embedding", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/wellDefined.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
        const test = visitor.visitTestResult.mock.calls[0][0];
        const content = await attachment.asUtf8String();
        expect(content).toEqual("Hello!");
        expect(test).toMatchObject({
          steps: [
            {
              steps: [
                {
                  type: "attachment",
                  name: "Embedding",
                  contentType: "text/plain",
                  originalFileName: attachment.getOriginalFileName(),
                },
              ],
            },
          ],
        });
      });

      it("should ignore the ill-formed embeddings property", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/embeddingsInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).not.toHaveBeenCalled();
      });

      it("should ignore an ill-formed embeddings element", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/embeddingsElementInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).not.toHaveBeenCalled();
      });

      it("should use application/octet-stream if no mime_type specified", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/mediaTypeMissing.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              steps: [
                {
                  contentType: "application/octet-stream",
                },
              ],
            },
          ],
        });
      });

      it("should use application/octet-stream if the mime_type is ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/mediaTypeInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              steps: [
                {
                  contentType: "application/octet-stream",
                },
              ],
            },
          ],
        });
      });

      it("should attach an empty file if no data is specified", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/dataMissing.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
        const content = await attachment.asBuffer();
        expect(content).toHaveLength(0);
      });

      it("should attach an empty file if the data is ill-formed", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/dataInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
        const content = await attachment.asBuffer();
        expect(content).toHaveLength(0);
      });

      it("should attach an empty file if the data is an ill-formed base64 string", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/dataInvalidBase64.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
        const content = await attachment.asBuffer();
        expect(content).toHaveLength(0);
      });

      it("should include an embedding's number if more than one", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/embeddings/twoEmbeddings.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(2);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              steps: [{ name: "Embedding 1" }, { name: "Embedding 2" }],
            },
          ],
        });
      });
    });

    describe("tags", () => {
      it("should parse feature tags", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/feature.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.arrayContaining([
            { name: "tag", value: "tag1" },
            { name: "tag", value: "tag2" },
          ]),
        });
      });

      it("should parse scenario tags", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/scenario.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.arrayContaining([
            { name: "tag", value: "tag1" },
            { name: "tag", value: "tag2" },
          ]),
        });
      });

      it("should ignore the ill-formed feature tags property", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/featureTagsInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore the ill-formed feature tag element", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/featureTagsElementInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore a feature tag with a missing name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/featureTagNameMissing.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore a feature tag with the ill-formed name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/featureTagNameInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore the ill-formed scenario tags property", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/scenarioTagsInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore the ill-formed scenario tag element", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/scenarioTagsElementInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore a scenario tag with a missing name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/scenarioTagNameMissing.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });

      it("should ignore a scenario tag with the ill-formed name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/tags/scenarioTagNameInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          labels: expect.not.arrayContaining([{ name: "tag" }]),
        });
      });
    });

    describe("backgrounds", () => {
      // TODO: implement background-to-fixture conversion
      it("should ignore backgrounds", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/reference/backgrounds/wellDefined.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          name: "Baz",
        });
      });
    });
  });

  describe("cucumber-jvm", () => {
    describe("embeddings", () => {
      it("should use the embedding's name as the attachment name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/cucumberjvm/embeddings/named.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              steps: [{ name: "Foo" }],
            },
          ],
        });
      });

      it("should ignore the ill-formed name", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/cucumberjvm/embeddings/nameInvalid.json": "cucumber.json",
        });

        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
        const test = visitor.visitTestResult.mock.calls[0][0];
        expect(test).toMatchObject({
          steps: [
            {
              steps: [{ name: "Embedding" }],
            },
          ],
        });
      });
    });
  });

  describe("behave", () => {
    it("should preserve multiline scenario descriptions and failure traces", async () => {
      const visitor = await readResults(cucumberjson, {
        "cucumberjsondata/behave/multilineText.json": "cucumber.json",
      });

      const trace = "ASSERT FAILED: Stock mismatch\n\n  Expected 3 items";
      expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
        description: "Check the stock.\nKeep the original count.",
        status: "failed",
        trace,
        steps: [{ status: "failed", trace }],
      });
    });

    describe("stepNames", () => {
      it("should join the keyword and the name with a whitespace", async () => {
        const visitor = await readResults(cucumberjson, {
          "cucumberjsondata/behave/stepNames/noSpaceAfterKeyword.json": "cucumber.json",
        });
        expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
        expect(visitor.visitTestResult.mock.calls[0][0]).toMatchObject({
          steps: [{ name: "Then pass" }],
        });
      });
    });

    it("should attach the table headings and rows to the step as CSV", async () => {
      const visitor = await readResults(cucumberjson, {
        "cucumberjsondata/behave/dataTable.json": "cucumber.json",
      });

      expect(visitor.visitAttachmentFile.mock.calls).toHaveLength(1);
      const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
      expect(await attachment.asUtf8String()).toBe('"item","count"\r\n"apple, green","2"\r\n"pear ""Anjou""","3"');
      expect(visitor.visitTestResult.mock.calls[0][0].steps).toMatchObject([
        {
          name: "Given the stock contains",
          steps: [
            {
              type: "attachment",
              name: "Data",
              contentType: "text/csv",
              originalFileName: attachment.getOriginalFileName(),
            },
          ],
        },
        { name: "When the stock has been processed", steps: [] },
      ]);
    });
  });

  describe("cucumberjs", () => {
    describe("step arguments", () => {
      describe("docstrings", () => {
        it("should parse a step's doc string", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/docStringWellDefined.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual("Lorem Ipsum");
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Description",
                    contentType: "text/markdown",
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should parse a step's data table", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/dataTableWellDefined.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(1);
          const attachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const content = await attachment.asUtf8String();
          expect(content).toEqual('"col1","col2"\r\n"val1","val2"');
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Data",
                    contentType: "text/csv",
                    originalFileName: attachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should parse multiple arguments", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/twoWellDefinedArguments.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(2);
          const docStringAttachment = visitor.visitAttachmentFile.mock.calls[0][0];
          const dataTableAttachment = visitor.visitAttachmentFile.mock.calls[1][0];
          const test = visitor.visitTestResult.mock.calls[0][0];
          const docStringContent = await docStringAttachment.asUtf8String();
          const dataTableContent = await dataTableAttachment.asUtf8String();
          expect(docStringContent).toEqual("Lorem Ipsum");
          expect(dataTableContent).toEqual('"col1","col2"\r\n"val1","val2"');
          expect(test).toMatchObject({
            steps: [
              {
                steps: [
                  {
                    type: "attachment",
                    name: "Description",
                    contentType: "text/markdown",
                    originalFileName: docStringAttachment.getOriginalFileName(),
                  },
                  {
                    type: "attachment",
                    name: "Data",
                    contentType: "text/csv",
                    originalFileName: dataTableAttachment.getOriginalFileName(),
                  },
                ],
              },
            ],
          });
        });

        it("should ignore an invalid step arguments property", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/argumentsPropertyInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore a invalid step arguments", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/argumentInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore a step's doc string with a missing content", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/docStringContentMissing.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });

        it("should ignore a step's doc string with an ill-formed content", async () => {
          const visitor = await readResults(cucumberjson, {
            "cucumberjsondata/cucumberjs/stepArguments/docStringContentInvalid.json": "cucumber.json",
          });

          expect(visitor.visitTestResult).toHaveBeenCalledTimes(1);
          expect(visitor.visitAttachmentFile).toHaveBeenCalledTimes(0);
          const test = visitor.visitTestResult.mock.calls[0][0];
          expect(test).toMatchObject({
            steps: [
              {
                steps: [],
              },
            ],
          });
        });
      });
    });
  });
});
