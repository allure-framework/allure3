import type { Meta, StoryObj } from "@storybook/preact-vite";

import { Button, ButtonLink, DropdownButton, IconButton } from "@/components/Button";
import { allureIcons } from "@/components/SvgIcon";

const meta: Meta<typeof Button> = {
  title: "Commons/Button",
  component: Button,
  argTypes: {
    text: {
      control: "text",
      description: "Text to be displayed on the button.",
    },
    size: {
      control: { type: "select" },
      options: ["xs", "s", "m", "l"],
      description: "Size of the button.",
    },
    style: {
      control: { type: "select" },
      options: ["primary", "outline", "ghost", "flat", "raised"],
      description: "Style of the button.",
    },
    action: {
      control: { type: "select" },
      options: ["default", "danger", "positive"],
      description: "Action type of the button.",
    },
    icon: {
      control: "text",
      description: "Icon to display on the button (provide the icon ID).",
    },
    iconColor: {
      control: { type: "select" },
      options: ["primary", "secondary"],
      description: "Color of the icon.",
    },
    isPending: {
      control: "boolean",
      description: "Whether the button shows a pending (loading) state.",
    },
    isDisabled: {
      control: "boolean",
      description: "Whether the button is disabled.",
    },
    fullWidth: {
      control: "boolean",
      description: "Whether the button takes the full width of its container.",
    },
    onClick: { action: "clicked", description: "Callback when the button is clicked." },
  },
  args: {
    text: "Button",
    size: "m",
    style: "primary",
    action: "default",
    isPending: false,
    isDisabled: false,
    fullWidth: false,
  },
};

export default meta;
type Story = StoryObj<typeof Button>;

export const Primary: Story = {
  args: {
    text: "Primary Button",
    style: "primary",
  },
};

export const Outline: Story = {
  args: {
    text: "Outline Button",
    style: "outline",
  },
};

export const WithIcon: Story = {
  args: {
    text: "Button with Icon",
    icon: allureIcons.lineArrowsChevronDown,
    style: "primary",
  },
};

export const Pending: Story = {
  args: {
    text: "Loading Button",
    isPending: true,
  },
};

export const Active: Story = {
  render: (args) => (
    <div style={{ display: "flex", gap: "8px" }}>
      {(["primary", "outline", "ghost", "flat", "raised"] as const).map((style) => (
        <Button {...args} key={style} style={style} text={style} />
      ))}
    </div>
  ),
  args: { isActive: true },
  argTypes: {
    isActive: {
      control: "boolean",
      description: "Whether the button is highlighted as active, e.g. while its menu is open.",
    },
  },
};

export const Disabled: Story = {
  args: {
    text: "Disabled Button",
    isDisabled: true,
  },
};

// IconButton stories
export const IconOnly: StoryObj<typeof IconButton> = {
  render: (args) => <IconButton {...args} />,
  args: {
    icon: allureIcons.lineArrowsChevronDown,
    style: "ghost",
    size: "m",
    isDisabled: false,
  },
};

// DropdownButton stories
export const Dropdown: StoryObj<typeof DropdownButton> = {
  render: (args) => <DropdownButton {...args} />,
  args: {
    text: "Dropdown Button",
    style: "primary",
    isExpanded: false,
  },
  argTypes: {
    isExpanded: {
      control: "boolean",
      description: "Whether the dropdown is expanded.",
    },
  },
};

export const Sizes: Story = {
  render: (args) => (
    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
      <Button {...args} size="xs" text="XS" />
      <Button {...args} size="s" text="S" />
      <Button {...args} size="m" text="M" />
      <Button {...args} size="l" text="L" />
    </div>
  ),
};

export const StylesAndActions: Story = {
  render: (args) => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, max-content)", gap: "8px" }}>
      {(["default", "danger", "positive"] as const).flatMap((action) =>
        (["primary", "outline", "ghost", "flat", "raised"] as const).map((style) => (
          <Button {...args} key={`${action}-${style}`} action={action} style={style} text={`${style} ${action}`} />
        )),
      )}
    </div>
  ),
};

export const FullWidth: Story = {
  args: { fullWidth: true, text: "Full width button" },
  parameters: { layout: "padded" },
};

export const IconColors: Story = {
  render: (args) => (
    <div style={{ display: "flex", gap: "8px" }}>
      <Button
        {...args}
        style="outline"
        icon={allureIcons.lineArrowsChevronDown}
        iconColor="primary"
        text="Primary icon"
      />
      <Button
        {...args}
        style="outline"
        icon={allureIcons.lineArrowsChevronDown}
        iconColor="secondary"
        text="Secondary icon"
      />
    </div>
  ),
};

export const AsLink: StoryObj<typeof ButtonLink> = {
  render: () => <ButtonLink href="https://allurereport.org" text="Open documentation" style="outline" />,
};

const ciLogos = [
  ["GitHub", allureIcons.github],
  ["GitLab", allureIcons.gitlab],
  ["Bitbucket", allureIcons.bitbucket],
  ["CircleCI", allureIcons.circleci],
  ["Jenkins", allureIcons.jenkins],
  ["Azure", allureIcons.azure],
  ["Amazon", allureIcons.amazon],
  ["Drone", allureIcons.drone],
  ["No icon", undefined],
] as const;

// the triggers of the pickers in the header of the report: the logos of the CI are 12px, the label is bold
export const HeaderTriggers: StoryObj<typeof DropdownButton> = {
  parameters: { layout: "padded" },
  render: () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
      {ciLogos.map(([name, icon]) => (
        <DropdownButton key={name} style="ghost" size="m" text={`${name} #123`} icon={icon} iconSize="xs" />
      ))}
      <DropdownButton style="ghost" size="m" text="Expanded" icon={allureIcons.github} iconSize="xs" isExpanded />
      <DropdownButton
        style="ghost"
        size="m"
        text="A pull request with a very long name"
        icon={allureIcons.github}
        iconSize="xs"
        isTextTruncated
      />
    </div>
  ),
};
