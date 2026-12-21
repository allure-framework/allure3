import type { Meta, StoryObj } from "@storybook/preact-vite";

import { Timeline } from "@/components/Timeline";
import type { TimlineTr } from "@/components/Timeline/types";

// @ts-ignore this is fine
import mockData from "./data.mock.json";

const meta: Meta<typeof Timeline> = {
  title: "Charts/Timeline",
  component: Timeline,
  parameters: {
    layout: "padded",
  },
  args: {
    translations: {
      empty: "No data",
      selected: (props: { count: number; percentage: string; minDuration: string; maxDuration: string }) =>
        `Selected ${props.count} tests (${props.percentage}%) with duration more than ${props.minDuration} and less than ${props.maxDuration}`,
    },
  },
};

export default meta;

type Story = StoryObj<typeof Timeline>;

export const Default: Story = {
  args: {
    data: mockData as unknown as TimlineTr[],
  },
};

const owner = (id: string, name: string) => ({ id, name, environment: "default" });
const base = 1_761_758_400_000;

const timelineTest = (id: string, name: string, thread: string, offset: number, duration: number, status = "passed") =>
  ({
    id,
    name,
    status,
    host: "ci-host",
    thread,
    start: base + offset,
    duration,
  }) as unknown as TimlineTr;

const timelineFixture = (
  id: string,
  type: "before" | "after",
  thread: string,
  offset: number,
  duration: number,
  owners: ReturnType<typeof owner>[],
  status = "passed",
) =>
  ({
    id,
    name: `${type === "before" ? "Start browser" : "Clean up data"} (${id})`,
    status,
    host: "ci-host",
    thread,
    start: base + offset,
    duration,
    fixture: { type, lane: 0, owners },
  }) as unknown as TimlineTr;

const fixtureData: TimlineTr[] = [
  timelineFixture("setup-1", "before", "worker-1", 0, 800, [owner("t1", "Login"), owner("t2", "Logout")]),
  timelineTest("t1", "Login", "worker-1", 800, 1500),
  timelineTest("t2", "Logout", "worker-1", 2300, 900, "failed"),
  timelineFixture(
    "teardown-1",
    "after",
    "worker-1",
    3200,
    600,
    [owner("t1", "Login"), owner("t2", "Logout")],
    "broken",
  ),
  timelineFixture("setup-2", "before", "worker-2", 200, 1200, [owner("t3", "Checkout")]),
  timelineTest("t3", "Checkout", "worker-2", 1400, 2200),
  timelineFixture("teardown-2", "after", "worker-2", 3600, 400, [owner("t3", "Checkout")]),
];

// before and after fixtures are drawn as separate lanes next to the tests of their thread
export const WithFixtures: Story = {
  args: {
    data: fixtureData,
    translations: {
      empty: "No data",
      selected: () => "",
      fixtureLabels: { before: "Set up", after: "Tear down", unknown: "Unknown" },
    },
  },
};

export const WithoutFixtures: Story = {
  args: {
    data: fixtureData.filter((item) => !("fixture" in item && item.fixture)),
  },
};

export const Empty: Story = {
  args: { data: [] },
};
