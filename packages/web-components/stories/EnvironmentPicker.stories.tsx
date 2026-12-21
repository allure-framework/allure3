import type { Meta, StoryObj } from "@storybook/preact-vite";
import { useState } from "preact/hooks";

import { EnvironmentPicker } from "@/components/EnvironmentPicker";

const labels = { environment: "Environment", all: "All environments" };

const meta: Meta<typeof EnvironmentPicker> = {
  title: "Components/EnvironmentPicker",
  component: EnvironmentPicker,
  parameters: { layout: "padded" },
  argTypes: {
    environments: { control: "object", description: "Available environments." },
    value: { control: "text", description: "Id of the selected environment, empty for all." },
    onChange: { action: "changed", description: "Called with the id of the picked environment." },
  },
  args: {
    environments: [
      { id: "chrome", name: "Chrome" },
      { id: "firefox", name: "Firefox" },
      { id: "safari", name: "Safari" },
    ],
    value: "",
    labels,
  },
  render: (args) => {
    const [value, setValue] = useState(args.value);

    return (
      <div style={{ minHeight: "200px" }}>
        <EnvironmentPicker {...args} value={value} onChange={setValue} />
      </div>
    );
  },
};

export default meta;
type Story = StoryObj<typeof EnvironmentPicker>;

export const Default: Story = {};

export const Selected: Story = {
  args: { value: "firefox" },
};

export const LongNames: Story = {
  args: {
    environments: [
      { id: "long-1", name: "Chrome 120 on macOS Sonoma 14.2 with a very long environment name that gets truncated" },
      { id: "long-2", name: "Firefox ESR 115 on Ubuntu 22.04 with another very long environment name for the menu" },
    ],
    value: "long-1",
  },
};

// the picker is hidden when there is nothing to choose from
export const SingleEnvironment: Story = {
  args: { environments: [{ id: "chrome", name: "Chrome" }] },
  render: (args) => (
    <div>
      <p>One environment, nothing is rendered below:</p>
      <EnvironmentPicker {...args} />
    </div>
  ),
};
