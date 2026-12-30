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
  // the lowest edge that the scrolling or clipping boxes from the parent up leave visible to a box with that position;
  // it is remembered for the other boxes under the same parent
  const clipBottom = (parent, position, known) => {
    if (!parent || parent === document.body) {
      return Infinity;
    }
    const cache = position === "fixed" ? known.fixed : position === "absolute" ? known.absolute : known.flow;
    let bottom = cache.get(parent);
    if (bottom === undefined) {
      const style = getComputedStyle(parent);
      // positioned boxes escape the overflow of the parents that are not their containing block
      const escapes =
        style.transform === "none" &&
        (position === "fixed" || (position === "absolute" && style.position === "static"));
      const clips =
        !escapes && style.overflowY !== "visible" && style.display !== "inline" && style.display !== "contents";
      bottom = Math.min(
        clips ? parent.getBoundingClientRect().bottom : Infinity,
        clipBottom(parent.parentElement, escapes ? position : style.position, known),
      );
      cache.set(parent, bottom);
    }
    return bottom;
  };
  const visibleBottom = (element, known) => {
    const { bottom } = element.getBoundingClientRect();
    const parent = element.parentElement;
    if (!parent || parent === document.body) {
      return bottom;
    }
    return Math.min(bottom, clipBottom(parent, getComputedStyle(element).position, known));
  };
  // the root's scrollHeight is never less than the iframe height, so it counts only when the content overflows;
  // otherwise the lowest box covers positioned content, which adds nothing to the offset heights
  const lowestBottom = () => {
    const limit = document.documentElement.clientHeight;
    const known = { flow: new Map(), absolute: new Map(), fixed: new Map() };
    let bottom = 0;
    for (const element of document.body?.querySelectorAll("*") ?? []) {
      if (bottom >= limit) {
        break;
      }
      // only a box reaching below the lowest one so far is worth the walk up its parents; the content of closed
      // details keeps its boxes
      if (element.getBoundingClientRect().bottom + window.scrollY <= bottom || element.checkVisibility?.() === false) {
        continue;
      }
      bottom = Math.max(bottom, visibleBottom(element, known) + window.scrollY);
    }
    return Math.min(bottom, limit);
  };
  const layoutProperty = /height|width|margin|padding|top|bottom|inset|flex|grid|gap|font|border|position|display/i;
  // whether an animation that ends soon is changing sizes; fades, moves and long-running animations do not count
  const isResizing = () =>
    document.getAnimations?.().some((animation) => {
      const end = animation.effect?.getComputedTiming().endTime;
      return (
        animation.playState === "running" &&
        end - animation.currentTime <= 1000 &&
        animation.effect.getKeyframes().some((frame) => Object.keys(frame).some((key) => layoutProperty.test(key)))
      );
    }) ?? false;
  // content whose height changes when the iframe shrinks depends on the viewport height, such as 50vh or a max-height
  // media query, and would keep resizing, so the iframe goes back to the height it had before and stays at least that tall
  let previous;
  let beforeShrink;
  let floor = 0;
  // content that grows together with the iframe, such as 100vh, would grow again with every resize, so the iframe keeps
  // its height until the content changes by itself
  let followsFrame = false;
  let changed = false;
  let mutated = false;
  const measure = (resizing) => {
    const body = document.body;
    const root = document.documentElement;
    const viewport = root.clientHeight;
    const overflow = root.scrollHeight > viewport ? root.scrollHeight : lowestBottom();
    const heights = [body?.scrollHeight ?? 0, body?.offsetHeight ?? 0, root.offsetHeight, overflow];
    const height = Math.ceil(Math.max(...heights));
    if (previous && viewport < previous.viewport) {
      beforeShrink ??= previous;
    }
    if (beforeShrink && !resizing) {
      if (viewport < beforeShrink.viewport && height !== beforeShrink.height) {
        floor = beforeShrink.viewport;
      } else {
        // content that does not get its height back with the old viewport was shrinking by itself
        if (viewport >= beforeShrink.viewport && Math.abs(height - beforeShrink.height) > 1) {
          floor = 0;
        }
        beforeShrink = undefined;
      }
    }
    const horizontalScrollbar = window.innerHeight - viewport;
    if (previous) {
      const grown = viewport - previous.viewport;
      if (grown === 0 && height !== previous.height) {
        followsFrame = false;
      } else if (
        grown > 0 &&
        // content added by a script can grow by as much as the frame just did; only the room for a scrollbar is
        // followed while the document is being changed
        (grown <= horizontalScrollbar || (!mutated && !resizing && !previous.resizing)) &&
        // viewport units are rounded, hence the pixel of tolerance
        Math.abs(height - previous.height - grown) <= 1
      ) {
        followsFrame = true;
      }
    }
    previous = { viewport, height, resizing };
    const wanted = followsFrame ? window.innerHeight : Math.max(height, floor) + horizontalScrollbar;
    return Math.min(wanted, ${HTML_PREVIEW_MAX_HEIGHT});
  };
  // how far below the frame a resize alone left the content; mutations do not chase content that is no lower than that
  let pushedBelow = 0;
  // the last growth caused by a mutation, and how many times in a row the content then got as far below the new frame
  let chased = {};
  let chases = 0;
  let heldSince;
  let cost = 0;
  let measuredAt = 0;
  const send = () => {
    const last = previous;
    const resizing = isResizing();
    const started = performance.now();
    const height = measure(resizing);
    measuredAt = performance.now();
    cost = measuredAt - started;
    scheduled = false;
    // a shrink waits for the end of the animation, so that the iframe does not chase the content, but not for
    // animations that keep starting again
    if (resizing && height < window.innerHeight) {
      heldSince ??= started;
      if (started - heldSince < 1000) {
        remeasure();
        return;
      }
    } else if (!resizing) {
      heldSince = undefined;
    }
    const excess = previous.height - previous.viewport;
    if (excess <= 0) {
      pushedBelow = 0;
    } else if (!changed && !mutated) {
      pushedBelow = Math.max(pushedBelow, excess);
    }
    // a mutation can grow the iframe only when the content height changed by more than the resize of the frame explains
    let grownByMutation =
      mutated &&
      excess > pushedBelow &&
      Math.abs(previous.height - last?.height - (previous.viewport - last?.viewport)) > 1;
    if (grownByMutation) {
      // a script that sizes content by the viewport after each resize would grow the iframe forever
      chases = window.innerHeight === chased.height && excess === chased.excess ? chases + 1 : 0;
      chased = { height, excess };
      grownByMutation = chases < 3;
    }
    if (changed || grownByMutation || height <= window.innerHeight) {
      parent.postMessage({ type, token, height }, "*");
    }
    changed = false;
    mutated = false;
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
  // positioned content, such as a menu, changes the size of neither the root nor the body, and its final size after a
  // transition is not a mutation either
  // a large document that keeps changing is measured less often, so that measuring takes about a tenth of the time
  let waiting = false;
  const remeasureMutation = () => {
    mutated = true;
    if (cost < 8 || performance.now() - measuredAt > cost * 10) {
      remeasure();
    } else if (!waiting) {
      waiting = true;
      setTimeout(() => {
        waiting = false;
        remeasure();
      }, cost * 10);
    }
  };
  document.addEventListener("transitionend", remeasureMutation);
  document.addEventListener("animationend", remeasureMutation);
  // an image or a stylesheet that arrives changes the content the same way a mutation does
  document.addEventListener("load", remeasureMutation, true);
  if ("MutationObserver" in window) {
    new MutationObserver(remeasureMutation).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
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
