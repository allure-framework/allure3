import type { Meta, StoryObj } from "@storybook/preact-vite";

import { TestResultError } from "@/components/TestResultError";
import type { TestResultErrorI18nKey } from "@/components/TestResultError";
import { ErrorDiff } from "@/components/TestResultError/ErrorDiff";
import type { ErrorDiffI18nKey } from "@/components/TestResultError/ErrorDiff";

const errorI18n = (key: TestResultErrorI18nKey) =>
  ({ error: "Error", noMessage: "No message", copy: "Copy", copied: "Copied", showDiff: "Show diff" })[key];

const diffI18n = (key: ErrorDiffI18nKey) =>
  ({
    "expected": "Expected",
    "actual": "Actual",
    "viewMode": "View mode",
    "compareBy": "Compare by",
    "unified": "Unified",
    "side-by-side": "Side by side",
    "chars": "Chars",
    "words": "Words",
    "lines": "Lines",
  })[key];

const trace = `AssertionError: expected 'Checkout' to equal 'Cart'
    at Object.<anonymous> (checkout.spec.ts:42:18)
    at processTicksAndRejections (node:internal/process/task_queues:95:5)`;

const meta: Meta<typeof TestResultError> = {
  title: "Components/TestResultError",
  component: TestResultError,
  parameters: { layout: "padded" },
  args: {
    i18n: errorI18n,
    onShowDiff: () => {},
    status: "failed",
    message: "AssertionError: expected 'Checkout' to equal 'Cart'",
    trace,
  },
};

export default meta;
type Story = StoryObj<typeof TestResultError>;

export const Default: Story = {};

export const WithDiff: Story = {
  args: { actual: "Checkout", expected: "Cart" },
};

export const Broken: Story = {
  args: { status: "broken", message: "TypeError: Cannot read properties of undefined (reading 'id')" },
};

export const NoMessage: Story = {
  args: { message: "", trace: undefined },
};

export const NoMessagePersistentHeader: Story = {
  args: { message: "", persistentHeader: true },
};

export const TraceOnly: Story = {
  args: { showMessage: false },
};

export const WithoutTrace: Story = {
  args: { trace: undefined },
};

export const Diff: StoryObj<typeof ErrorDiff> = {
  render: () => (
    <ErrorDiff
      i18n={diffI18n}
      expected={"Order total: 120\nDelivery: courier\nPayment: card"}
      actual={"Order total: 125\nDelivery: pickup\nPayment: card"}
    />
  ),
};
