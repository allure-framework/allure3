import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { HtmlPreview } from "./HtmlPreview";
import { HTML_PREVIEW_RESIZE_MESSAGE_TYPE, createHtmlPreviewDocument } from "./htmlPreviewDocument";

afterEach(cleanup);

describe("createHtmlPreviewDocument", () => {
  it("keeps the attachment scripts and styles", () => {
    const result = createHtmlPreviewDocument(
      "<html><head><style>p{color:red}</style></head><body><script>window.ran=1</script></body></html>",
      "token",
      false,
    );

    expect(result).toContain("<style>p{color:red}</style>");
    expect(result).toContain("window.ran=1");
  });

  it("locks the document down with its own CSP and drops base, refresh and foreign CSP", () => {
    const result = createHtmlPreviewDocument(
      `<html><head><base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=https://evil.test/"><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body></body></html>`,
      "token",
      false,
    );

    expect(result).not.toContain("evil.test");
    expect(result).not.toContain("default-src *");
    expect(result).toContain("connect-src 'none'");
    expect(result).toContain('name="referrer"');
  });

  it("guards history calls before the attachment scripts run", () => {
    const result = createHtmlPreviewDocument(
      "<html><head><script>window.first=1</script></head><body></body></html>",
      "token",
      false,
    );

    expect(result).toContain("history[name]");
    expect(result.indexOf("history[name]")).toBeLessThan(result.indexOf("window.first=1"));
  });

  it("adds dark theme styles only for the dark theme", () => {
    expect(createHtmlPreviewDocument("<p>x</p>", "token", true)).toContain("#1c1c1e");
    expect(createHtmlPreviewDocument("<p>x</p>", "token", false)).not.toContain("#1c1c1e");
  });
});

describe("html preview resize script", () => {
  const DEFAULT_IFRAME_HEIGHT = 150;

  const runResizeScript = (fakeDocument: object, fakeWindow: object) => {
    const srcDoc = createHtmlPreviewDocument("<p>x</p>", "token", false);
    const script = [...new DOMParser().parseFromString(srcDoc, "text/html").querySelectorAll("script")].at(-1)!;
    const heights: number[] = [];
    // oxlint-disable-next-line typescript/no-implied-eval
    const run = new Function(
      "document",
      "window",
      "parent",
      "requestAnimationFrame",
      "setTimeout",
      script.textContent!,
    );

    run(
      fakeDocument,
      fakeWindow,
      { postMessage: (message: { height: number }) => heights.push(message.height) },
      (callback: () => void) => callback(),
      (callback: () => void) => callback(),
    );

    return heights;
  };

  const reportedHeight = ({
    flow,
    scroll,
    lowest,
    scrollbar = 0,
  }: {
    flow: number;
    scroll: number;
    lowest: number;
    scrollbar?: number;
  }) => {
    const box = { scrollHeight: flow, offsetHeight: flow };

    return runResizeScript(
      {
        body: { ...box, querySelectorAll: () => [{ getBoundingClientRect: () => ({ bottom: lowest }) }] },
        documentElement: { offsetHeight: flow, scrollHeight: scroll, clientHeight: DEFAULT_IFRAME_HEIGHT },
        addEventListener: () => {},
      },
      { addEventListener: () => {}, scrollY: 0, innerHeight: DEFAULT_IFRAME_HEIGHT + scrollbar },
    ).at(-1);
  };

  // an iframe with a horizontal scrollbar that takes each reported height, as the preview does
  const scrolledPreview = (contentHeight: (frameHeight: number) => number) => {
    const scrollbar = 15;
    let frame = DEFAULT_IFRAME_HEIGHT;
    let load = () => {};
    const box = {
      get scrollHeight() {
        return contentHeight(frame);
      },
      get offsetHeight() {
        return contentHeight(frame);
      },
    };
    const heights = runResizeScript(
      {
        body: Object.defineProperties({ querySelectorAll: () => [] }, Object.getOwnPropertyDescriptors(box)) as object,
        documentElement: {
          get offsetHeight() {
            return contentHeight(frame);
          },
          get scrollHeight() {
            return Math.max(contentHeight(frame), frame - scrollbar);
          },
          get clientHeight() {
            return frame - scrollbar;
          },
        },
        addEventListener: () => {},
      },
      {
        addEventListener: (type: string, listener: () => void) => {
          if (type === "load") {
            load = listener;
          }
        },
        scrollY: 0,
        get innerHeight() {
          return frame;
        },
      },
    );

    return () => {
      for (let round = 0; round < 5; round++) {
        frame = heights.at(-1)!;
        load();
      }

      return heights.slice(-3);
    };
  };

  it.each([
    ["a full-height panel", (frame: number) => frame, 165],
    ["a panel slightly shorter than the frame", (frame: number) => frame - 10, 155],
    ["a panel of 98% of the frame", (frame: number) => Math.ceil(frame * 0.98), 162],
  ])("settles for %s next to a horizontal scrollbar", (_, contentHeight, height) => {
    expect(scrolledPreview(contentHeight)()).toEqual([height, height, height]);
  });

  it("sizes the preview again when a full-height panel is replaced by a short row", () => {
    let content = (frame: number) => frame;
    const settle = scrolledPreview((frame) => content(frame));
    settle();
    content = () => 50;

    expect(settle()).toEqual([65, 65, 65]);
  });

  it("lets the preview shrink when the content kept shrinking on its own while the frame did", () => {
    let content: (frame: number) => number = () => 300;
    const settle = scrolledPreview((frame) => content(frame));
    settle();
    let collapsed = false;
    content = (frame) => {
      collapsed ||= frame < 315;
      return collapsed ? 100 : 200;
    };

    expect(settle()).toEqual([115, 115, 115]);
  });

  it("reports the height of content shorter than the iframe", () => {
    expect(reportedHeight({ flow: 50, scroll: DEFAULT_IFRAME_HEIGHT, lowest: 34 })).toBe(50);
  });

  it("keeps room for positioned content that takes no space in the flow", () => {
    expect(reportedHeight({ flow: 8, scroll: DEFAULT_IFRAME_HEIGHT, lowest: 62 })).toBe(62);
  });

  it("ignores boxes that are clipped below the iframe", () => {
    expect(reportedHeight({ flow: 50, scroll: DEFAULT_IFRAME_HEIGHT, lowest: 900 })).toBe(DEFAULT_IFRAME_HEIGHT);
  });

  it("adds the height taken by a horizontal scrollbar", () => {
    expect(reportedHeight({ flow: 50, scroll: DEFAULT_IFRAME_HEIGHT, lowest: 34, scrollbar: 15 })).toBe(65);
  });

  it("reports the scroll height of overflowing content", () => {
    expect(reportedHeight({ flow: 50, scroll: 1036, lowest: 1036 })).toBe(1036);
  });
});

describe("HtmlPreview", () => {
  it("runs scripts in an opaque origin sandbox", async () => {
    render(<HtmlPreview attachment={{ text: "<html><body><script>1</script></body></html>" }} />);

    const iframe = (await screen.findByTitle("HTML attachment")) as HTMLIFrameElement;

    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("srcdoc")).toContain("<script>1</script>");
  });

  it("sizes the iframe from the resize message of its own document", async () => {
    render(<HtmlPreview attachment={{ text: "<html><body>row</body></html>" }} />);

    const iframe = (await screen.findByTitle("HTML attachment")) as HTMLIFrameElement;
    const token = /const token = "([^"]+)"/.exec(iframe.getAttribute("srcdoc") ?? "")?.[1];
    const send = (messageToken: string | undefined, source: MessageEventSource | null) =>
      fireEvent(
        window,
        new MessageEvent("message", {
          data: { type: HTML_PREVIEW_RESIZE_MESSAGE_TYPE, token: messageToken, height: 640 },
          source,
        }),
      );

    send("wrong", iframe.contentWindow);
    send(token, null);
    expect(iframe.getAttribute("height")).toBeNull();

    send(token, iframe.contentWindow);
    await waitFor(() => expect(iframe.getAttribute("height")).toBe("640"));
  });
});
