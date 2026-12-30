export const HTML_PREVIEW_RESIZE_MESSAGE_TYPE = "allure:html-preview:resize";

const HTML_PREVIEW_MAX_HEIGHT = 10000;

const HTML_PREVIEW_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
  "img-src data: blob: https:",
  "media-src data: blob: https:",
  "font-src data: https:",
  "style-src 'unsafe-inline' https:",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
].join("; ");

const DARK_STYLE =
  ":root,html,body{background:#1c1c1e !important;color:#e5e5e7 !important;}body *{border-color:rgba(255,255,255,0.12) !important;}";

// The preview is an `about:srcdoc` document, whose URL cannot be rewritten: `history.pushState` and
// `history.replaceState` throw there. Self-contained pages (e.g. bundled by Zundler) call them while
// loading and stop on the exception, so the calls are made harmless instead.
const HISTORY_GUARD_SCRIPT = `
(() => {
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) {
      try {
        return original.apply(this, args);
      } catch {
        return undefined;
      }
    };
  }
})();
`;

const createResizeScript = (token: string) => `
(() => {
  const type = ${JSON.stringify(HTML_PREVIEW_RESIZE_MESSAGE_TYPE)};
  const token = ${JSON.stringify(token)};
  let scheduled = false;
  // the root's scrollHeight is never less than the iframe height, so it counts only when the content overflows;
  // otherwise the lowest box covers positioned content, which adds nothing to the offset heights
  const lowestBottom = () => {
    let bottom = 0;
    for (const element of document.body?.querySelectorAll("*") ?? []) {
      // the content of closed details keeps its boxes
      if (element.checkVisibility?.() === false) {
        continue;
      }
      bottom = Math.max(bottom, element.getBoundingClientRect().bottom + window.scrollY);
    }
    return Math.min(bottom, document.documentElement.clientHeight);
  };
  // content whose height changes when the iframe shrinks depends on the viewport height, such as 50vh or a max-height
  // media query, and would keep resizing, so the iframe goes back to the height it had before and stays at least that tall
  let previous;
  let floor = 0;
  // content that grows together with the iframe, such as 100vh, would grow again with the room for a scrollbar, so the
  // iframe keeps its height until the content changes by itself
  let followsFrame = false;
  const measure = () => {
    const body = document.body;
    const root = document.documentElement;
    const viewport = root.clientHeight;
    const overflow = root.scrollHeight > viewport ? root.scrollHeight : lowestBottom();
    const heights = [body?.scrollHeight ?? 0, body?.offsetHeight ?? 0, root.offsetHeight, overflow];
    const height = Math.ceil(Math.max(...heights));
    if (previous && viewport < previous.viewport && height !== previous.height) {
      floor = previous.viewport;
    }
    const horizontalScrollbar = window.innerHeight - viewport;
    if (previous) {
      const grown = viewport - previous.viewport;
      if (grown === 0 && height !== previous.height) {
        followsFrame = false;
      } else if (grown > 0 && grown <= horizontalScrollbar && Math.abs(height - previous.height - grown) <= 1) {
        // viewport units are rounded, hence the pixel of tolerance
        followsFrame = true;
      }
    }
    previous = { viewport, height };
    const wanted = followsFrame ? window.innerHeight : Math.max(height, floor) + horizontalScrollbar;
    return Math.min(wanted, ${HTML_PREVIEW_MAX_HEIGHT});
  };
  let changed = false;
  const send = () => {
    const height = measure();
    if (changed || height <= window.innerHeight) {
      parent.postMessage({ type, token, height }, "*");
    }
    scheduled = false;
    changed = false;
  };
  const remeasure = () => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(send);
    }
  };
  const schedule = () => {
    changed = true;
    remeasure();
  };
  window.addEventListener("load", schedule);
  // a resize of the iframe does not reach the observer when the content keeps its height, so the measurement is
  // taken again, but it cannot grow the iframe: content positioned below the frame would push it down forever
  window.addEventListener("resize", remeasure);
  document.addEventListener("DOMContentLoaded", schedule);
  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    if (document.body) {
      observer.observe(document.body);
    }
  }
  setTimeout(schedule, 0);
  setTimeout(schedule, 500);
})();
`;

const createElementWithText = (doc: Document, tag: string, text: string) => {
  const element = doc.createElement(tag);
  element.textContent = text;
  return element;
};

const createMeta = (doc: Document, attributes: Record<string, string>) => {
  const meta = doc.createElement("meta");
  Object.entries(attributes).forEach(([name, value]) => meta.setAttribute(name, value));
  return meta;
};

export const createHtmlPreviewDocument = (html: string, token: string, dark: boolean) => {
  const doc = new DOMParser().parseFromString(html.replace(/^﻿/, ""), "text/html");

  doc.querySelectorAll("base, meta[http-equiv]").forEach((element) => element.remove());
  doc.head.prepend(
    createMeta(doc, { charset: "utf-8" }),
    createMeta(doc, { "http-equiv": "Content-Security-Policy", "content": HTML_PREVIEW_CSP }),
    createMeta(doc, { name: "referrer", content: "no-referrer" }),
    createElementWithText(doc, "script", HISTORY_GUARD_SCRIPT),
  );
  if (dark) {
    doc.head.append(createElementWithText(doc, "style", DARK_STYLE));
  }
  doc.body.append(createElementWithText(doc, "script", createResizeScript(token)));

  return `<!DOCTYPE html>${doc.documentElement.outerHTML}`;
};
