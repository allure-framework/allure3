import type { Meta, StoryObj } from "@storybook/preact-vite";
import { useArgs } from "storybook/preview-api";

import { SearchBox } from "@/components/SearchBox";

const meta: Meta<typeof SearchBox> = {
  title: "Commons/SearchBox",
  component: SearchBox,
  args: {
    placeholder: "Search",
    value: "",
    changeDebounce: 300,
  },
  argTypes: {
    placeholder: {
      control: "text",
      description: "Placeholder text for the search input.",
    },
    value: {
      control: "text",
      description: "Current value of the search input.",
    },
    error: {
      control: "text",
      description: "Error message displayed under the input.",
    },
    changeDebounce: {
      control: "number",
      description: "Debounce time for the onChange callback (in milliseconds).",
    },
  },
  render: (args) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const [, updateArgs] = useArgs();

    return (
      <SearchBox
        {...args}
        onChange={(value) => {
          updateArgs({ value });
          console.log("Search value:", value);
        }}
      />
    );
  },
};

export default meta;
type Story = StoryObj<typeof SearchBox>;

export const Default: Story = {};

export const WithPlaceholder: Story = {
  args: {
    placeholder: "Search for items...",
  },
};

export const WithInitialValue: Story = {
  args: {
    placeholder: "Search here...",
    value: "Initial Value",
  },
};

export const DebouncedSearch: Story = {
  args: {
    placeholder: "Type to search...",
    changeDebounce: 1000,
  },
};

export const WithError: Story = {
  args: {
    value: "[",
    error: "Invalid regular expression",
  },
};

export const WithSlots: Story = {
  args: {
    placeholder: "Search tests",
    leadingSlot: <span aria-hidden>🔍</span>,
    trailingSlot: <span aria-hidden>⌘K</span>,
  },
};
