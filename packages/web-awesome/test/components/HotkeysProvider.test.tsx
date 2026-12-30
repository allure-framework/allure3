import { cleanup, render } from "@testing-library/preact";
import { epic, feature, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// Every action a binding can trigger becomes a stub, so pressing a navigation key here changes no
// store. Only the scope and the enabled flag are real values: the tree pane has the focus.
vi.mock("@/stores/keyboardActions", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const stubs = Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [name, typeof value === "function" ? vi.fn() : value]),
  );

  return { ...stubs, getHotkeyScope: () => "tree", isHotkeysEnabled: () => true };
});

vi.mock("@/stores/keyboard", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  focusTreePane: vi.fn(),
  isHotkeyScopeActive: () => true,
  toggleHotkeysHelp: vi.fn(),
}));

vi.mock("@/stores/layout", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  toggleLayout: vi.fn(),
}));

import { HotkeysProvider } from "@/components/HotkeysProvider";
import { toggleLayout } from "@/stores/layout";

const press = (init: KeyboardEventInit, target: HTMLElement = document.body): KeyboardEvent => {
  // cancelable, or preventDefault() would do nothing and every key would look allowed
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });

  target.dispatchEvent(event);

  return event;
};

describe("HotkeysProvider", () => {
  beforeEach(async () => {
    await epic("coverage");
    await feature("keyboard-navigation");
    await story("browser-shortcuts");
    vi.clearAllMocks();
    render(<HotkeysProvider />);
  });

  afterEach(() => {
    cleanup();
  });

  it.each(["Enter", " "])("reserves %j for native activation only on opted-in buttons", (key) => {
    const { getByText } = render(
      <div>
        <button type="button" data-native-activation="">
          Variables
        </button>
        <button type="button">Tree item</button>
      </div>,
    );

    expect(press({ key }, getByText("Variables")).defaultPrevented).toBe(false);
    expect(press({ key }, getByText("Tree item")).defaultPrevented).toBe(true);
  });

  it.each([
    { name: "c", init: { key: "c", code: "KeyC" } },
    { name: "a", init: { key: "a", code: "KeyA" } },
    { name: "ArrowDown", init: { key: "ArrowDown", code: "ArrowDown" } },
    { name: "Shift + +", init: { key: "+", code: "Equal", shiftKey: true } },
  ])("keeps the page from scrolling on the tree key $name", ({ init }) => {
    expect(press(init).defaultPrevented).toBe(true);
  });

  it.each([
    { name: "Ctrl+C", init: { key: "c", code: "KeyC", ctrlKey: true } },
    { name: "Cmd+C", init: { key: "c", code: "KeyC", metaKey: true } },
    { name: "Ctrl+A", init: { key: "a", code: "KeyA", ctrlKey: true } },
    { name: "Cmd+A", init: { key: "a", code: "KeyA", metaKey: true } },
    { name: "Ctrl+F", init: { key: "f", code: "KeyF", ctrlKey: true } },
    { name: "Cmd+F", init: { key: "f", code: "KeyF", metaKey: true } },
    { name: "Cmd+Z", init: { key: "z", code: "KeyZ", metaKey: true } },
    { name: "Alt+ArrowLeft", init: { key: "ArrowLeft", code: "ArrowLeft", altKey: true } },
    { name: "Shift+ArrowRight", init: { key: "ArrowRight", code: "ArrowRight", shiftKey: true } },
    { name: "Shift+ArrowDown", init: { key: "ArrowDown", code: "ArrowDown", shiftKey: true } },
  ])("leaves the browser shortcut $name to the browser", ({ init }) => {
    expect(press(init).defaultPrevented).toBe(false);
  });

  it("still runs a hotkey that is bound with Ctrl or Cmd", () => {
    const event = press({ key: "\\", code: "Backslash", ctrlKey: true });

    expect(toggleLayout).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });
});
