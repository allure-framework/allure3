import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { MarkdownPreview } from "./MarkdownPreview";

afterEach(cleanup);

const DEFAULT_IFRAME_HEIGHT = 150;

const loadWithContentHeight = (iframe: HTMLIFrameElement, contentHeight: number) => {
  const { documentElement, body } = iframe.contentDocument!;

  Object.defineProperties(documentElement, {
    scrollHeight: { configurable: true, value: Math.max(contentHeight, DEFAULT_IFRAME_HEIGHT) },
    offsetHeight: { configurable: true, value: contentHeight },
  });
  Object.defineProperties(body, {
    scrollHeight: { configurable: true, value: contentHeight },
    offsetHeight: { configurable: true, value: contentHeight },
  });
  body.getBoundingClientRect = () => ({ height: contentHeight }) as DOMRect;

  fireEvent.load(iframe);
};

describe("MarkdownPreview", () => {
  it.each([
    ["shorter", 36],
    ["taller", 906],
  ])("fits content that is %s than the default iframe height", async (_, contentHeight) => {
    render(<MarkdownPreview attachment={{ text: "One line" }} />);

    const iframe = (await screen.findByTitle("Markdown attachment")) as HTMLIFrameElement;

    loadWithContentHeight(iframe, contentHeight);

    await waitFor(() => expect(iframe.getAttribute("height")).toBe(String(contentHeight)));
  });
});
