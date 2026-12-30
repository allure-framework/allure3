// @vitest-environment jsdom
import type { HistoryTestResult } from "@allurereport/core-api";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";
import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { TrHistoryItem } from "@/components/TestResult/TrHistory/TrHistoryItem";

beforeEach(async () => {
  await epic("coverage");
  await feature("ui-components");
  await story("TrHistoryItem");
  await label("coverage", "ui-components");
});

afterEach(cleanup);

const renderHistory = (details: Partial<HistoryTestResult>) =>
  render(<TrHistoryItem historyTr={{ id: "previous", name: "Checkout", url: "", status: "failed", ...details }} />);

const toggle = () => screen.getByRole("button", { name: "toggle history error" });

describe("components > TrHistoryItem", () => {
  it("reveals a stack trace without a message", () => {
    renderHistory({ trace: "at checkout" });
    fireEvent.click(toggle());
    expect(screen.getByText("at checkout")).toBeTruthy();
  });

  it("falls back to the nested message when local text is blank", () => {
    renderHistory({ message: "  ", error: { message: "Order rejected" } });
    fireEvent.click(toggle());
    expect(screen.getByText("Order rejected")).toBeTruthy();
  });

  it("prefers local text and retains the nested stack and comparison", () => {
    renderHistory({
      message: "Local message",
      error: { message: "Old message", trace: "Nested stack", actual: "42", expected: "43" },
    });
    fireEvent.click(toggle());
    expect(screen.queryByText("Old message")).toBeNull();
    fireEvent.click(screen.getByText("Local message"));
    expect(screen.getByText("Nested stack")).toBeTruthy();
    expect(screen.getByTestId("test-result-diff-button")).toBeTruthy();
  });

  it("omits the toggle when there is nothing to display", () => {
    renderHistory({ message: " ", error: { trace: "" } });
    expect(screen.queryByRole("button", { name: "toggle history error" })).toBeNull();
  });
});
