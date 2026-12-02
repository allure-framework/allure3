import { epic, feature, label, story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  getHistoryUrl,
  goTo,
  isSameDocumentUrl,
  toCredentialedHistoryUrl,
  toSameDocumentHistoryUrl,
} from "../../../src/stores/url/helpers.js";

describe("stores > url > helpers", () => {
  beforeEach(async () => {
    await label("layer", "unit");
    await label("component", "web-commons");
    await epic("coverage");
    await feature("url-routing");
    await story("helpers");
    await label("coverage", "url-routing");
  });

  afterEach(() => {
    document.querySelectorAll("base").forEach((base) => base.remove());
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  describe("isSameDocumentUrl", () => {
    it("matches same Windows network-share file document URLs", () => {
      const currentHref = "file://filer/share/report.html?filter=retry#old";
      const nextUrl = new URL("file://filer/share/report.html?retry=true#testresult/1");

      expect(isSameDocumentUrl(nextUrl, currentHref)).toBe(true);
    });

    it("rejects different Windows network-share file document URLs", () => {
      const currentHref = "file://filer/share/report.html";
      const nextUrl = new URL("file://filer/other/report.html#testresult/1");

      expect(isSameDocumentUrl(nextUrl, currentHref)).toBe(false);
    });
  });

  describe("toSameDocumentHistoryUrl", () => {
    it("formats same-document query and hash relative to the current file", () => {
      const url = new URL("file://filer/share/report.html?retry=true#testresult/1");

      expect(toSameDocumentHistoryUrl(url)).toBe("report.html?retry=true#testresult/1");
    });

    it("formats same-document hash-only routes relative to the current file", () => {
      const url = new URL("file://filer/share/report.html#testresult/1");

      expect(toSameDocumentHistoryUrl(url)).toBe("report.html#testresult/1");
    });

    it("formats same-document root routes as a relative file URL", () => {
      const url = new URL("file://filer/share/report.html");

      expect(toSameDocumentHistoryUrl(url)).toBe("report.html");
    });
  });

  describe("getHistoryUrl", () => {
    it("uses a relative history URL for same-document Windows network-share file URLs", () => {
      const currentHref = "file://filer/share/report.html";
      const nextUrl = new URL("file://filer/share/report.html#testresult/1");

      expect(getHistoryUrl(nextUrl, currentHref)).toBe("report.html#testresult/1");
    });

    it("uses a relative history URL for same-document Windows network-share file URLs with query params", () => {
      const currentHref = "file://filer/share/report.html?filter=retry";
      const nextUrl = new URL("file://filer/share/report.html?retry=true#testresult/1");

      expect(getHistoryUrl(nextUrl, currentHref)).toBe("report.html?retry=true#testresult/1");
    });

    it("keeps same-document navigation on the current file when a base URL points to the containing directory", () => {
      const currentHref = `${window.location.origin}/share/report.html`;
      const base = document.createElement("base");

      window.history.replaceState(null, "", currentHref);
      base.href = new URL(".", window.location.href).href;
      document.head.prepend(base);

      const historyUrl = getHistoryUrl(new URL(`${currentHref}#testresult/1`), window.location.href);

      window.history.pushState(null, "", historyUrl);

      expect(window.location.href).toBe(`${currentHref}#testresult/1`);
    });
  });

  // Browsers drop `user:pass@` from `location.href` and `<base href>`, but keep it in `document.URL`
  describe("credentialed document URLs", () => {
    const documentHref = "https://user:pass@host/path/index.html";
    const currentHref = "https://host/path/index.html";

    it("keeps the credentials of the document URL in a same-document history URL", () => {
      const nextUrl = new URL("https://host/path/index.html?status=skipped#testresult/1");

      expect(getHistoryUrl(nextUrl, currentHref, documentHref)).toBe(
        "https://user:pass@host/path/index.html?status=skipped#testresult/1",
      );
    });

    it("keeps the credentials for string targets", () => {
      expect(getHistoryUrl(`${currentHref}?status=skipped`, currentHref, documentHref)).toBe(
        "https://user:pass@host/path/index.html?status=skipped",
      );
      expect(getHistoryUrl("#suites/1", currentHref, documentHref)).toBe(
        "https://user:pass@host/path/index.html#suites/1",
      );
    });

    it("drops the search and hash of the document URL that the target does not have", () => {
      const nextUrl = new URL("https://host/path/index.html");

      expect(toCredentialedHistoryUrl(nextUrl, `${documentHref}?status=failed#old`)).toBe(documentHref);
    });

    it("keeps relative history URLs when the document URL has no credentials", () => {
      const nextUrl = new URL("https://host/path/index.html?status=skipped");

      expect(toCredentialedHistoryUrl(nextUrl, currentHref)).toBeUndefined();
      expect(getHistoryUrl(nextUrl, currentHref, currentHref)).toBe("index.html?status=skipped");
    });

    it("passes the credentialed document URL to history.replaceState", () => {
      window.history.replaceState(null, "", "/path/index.html");
      vi.spyOn(document, "URL", "get").mockReturnValue(
        `${window.location.protocol}//user:pass@${window.location.host}/path/index.html`,
      );
      const replaceState = vi.spyOn(window.history, "replaceState").mockImplementation(() => undefined);

      goTo(`${window.location.origin}/path/index.html?status=skipped`, { replace: true });

      expect(replaceState).toHaveBeenCalledWith(
        null,
        "",
        `${window.location.protocol}//user:pass@${window.location.host}/path/index.html?status=skipped`,
      );
    });
  });
});
