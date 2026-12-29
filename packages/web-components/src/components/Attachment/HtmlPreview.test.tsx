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
    const srcDoc = createHtmlPreviewDocument("<p>x</p>", "token", false);
    const script = [...new DOMParser().parseFromString(srcDoc, "text/html").querySelectorAll("script")].at(-1)!;
    const box = { scrollHeight: flow, offsetHeight: flow };
    const fakeDocument = {
      body: { ...box, querySelectorAll: () => [{ getBoundingClientRect: () => ({ bottom: lowest }) }] },
      documentElement: { offsetHeight: flow, scrollHeight: scroll, clientHeight: DEFAULT_IFRAME_HEIGHT },
      addEventListener: () => {},
    };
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
      { addEventListener: () => {}, scrollY: 0, innerHeight: DEFAULT_IFRAME_HEIGHT + scrollbar },
      { postMessage: (message: { height: number }) => heights.push(message.height) },
      (callback: () => void) => callback(),
      (callback: () => void) => callback(),
    );

    return heights.at(-1);
  };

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
