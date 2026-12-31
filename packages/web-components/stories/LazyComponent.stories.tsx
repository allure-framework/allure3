import type { Meta, StoryObj } from "@storybook/preact-vite";
import type { ComponentType } from "preact";
import { useMemo } from "preact/hooks";

import { LazyComponent } from "@/components/LazyComponent";
import { Spinner } from "@/components/Spinner";
import { Text } from "@/components/Typography";

type GreetingProps = { name: string };

const Greeting: ComponentType<GreetingProps> = ({ name }) => (
  <Text type="ui" size="m">
    Hello, {name}!
  </Text>
);

const meta: Meta<typeof LazyComponent<GreetingProps>> = {
  title: "Components/LazyComponent",
  component: LazyComponent,
  parameters: { layout: "padded" },
  args: {
    componentProps: { name: "Allure" },
    fallback: <Spinner />,
    errorMessage: "Failed to load the component",
    retryLabel: "Retry",
  },
};

export default meta;
type Story = StoryObj<typeof meta>;

export const Loaded: Story = {
  args: { loader: async () => ({ default: Greeting }) },
};

// the loader never resolves, so the fallback stays on the screen
export const Loading: Story = {
  args: { loader: () => new Promise(() => {}) },
};

export const Failed: Story = {
  args: {
    loader: async () => {
      throw new Error("Network error");
    },
  },
};

const FailsTwiceThenLoads = (args: Parameters<typeof LazyComponent<GreetingProps>>[0]) => {
  const loader = useMemo(() => {
    let attempts = 0;

    return async () => {
      attempts += 1;

      if (attempts < 3) {
        throw new Error("Network error");
      }

      return { default: Greeting };
    };
  }, []);

  return <LazyComponent {...args} loader={loader} />;
};

// the loader rejects twice: click "Retry" until the component loads
export const RetryUntilLoaded: Story = {
  render: (args) => <FailsTwiceThenLoads {...args} />,
};
