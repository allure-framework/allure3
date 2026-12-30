import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type Page, test } from "@playwright/test";
import { epic, feature, label, layer, story } from "allure-js-commons";
import getPort from "get-port";

import { type AllureStaticServer, serve } from "../../src/index.js";

const baseDir = dirname(fileURLToPath(import.meta.url));
const servePath = join(baseDir, "fixtures");
const sampleFilePath = join(servePath, "sample.json");
const fixtures = {
  json: {
    content: "Hello world!",
  },
};

let server: AllureStaticServer;
let port: number;
let url: string;

test.beforeEach(async () => {
  await layer("e2e");
  await epic("coverage");
  await feature("static-server");
  await story("live");
  await label("coverage", "static-server");

  port = await getPort();
  url = `http://localhost:${port}`;

  try {
    await rm(sampleFilePath);
  } catch {}
});

test.afterEach(async () => {
  await server.stop();
});

// The load event doesn't cover the page's own fetch, which would otherwise pick up a sample written afterwards.
const openSample = async (page: Page) => {
  const firstSample = page.waitForResponse(`${url}/sample.json`);
  await page.goto(url);
  await firstSample;
};

test("doesn't reload the page when a file changes and live reload is disabled", async ({ page }) => {
  server = await serve({ port, servePath, live: false });

  await openSample(page);

  const prevContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(prevContent).not.toEqual(fixtures.json.content);

  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await page.waitForTimeout(200);

  const actualContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(actualContent).not.toEqual(fixtures.json.content);
});

test("reloads the page when a file changes", async ({ page }) => {
  server = await serve({ port, servePath, live: true });

  await openSample(page);
  await page.waitForURL(url);

  const prevContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(prevContent).not.toEqual(fixtures.json.content);

  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await page.waitForTimeout(200);

  const actualContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(actualContent).toEqual(fixtures.json.content);
});

test("lets the page handle live reload without a full reload", async ({ page }) => {
  server = await serve({ port, servePath, live: true });

  await openSample(page);
  await page.evaluate(() => {
    Object.assign(window, { allureReportOptions: { reportUuid: "same" } });
    (window as Window & { __allureLiveReload?: () => void }).__allureLiveReload = () => {
      document.body.dataset.liveReload = "handled";
    };
  });

  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await test.expect(page.locator("body")).toHaveAttribute("data-live-reload", "handled");

  const actualContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(actualContent).not.toEqual(fixtures.json.content);
});

test("reloads the page manually even when live reload is disabled", async ({ page }) => {
  server = await serve({ port, servePath, live: false });

  await openSample(page);

  const prevContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(prevContent).not.toEqual(fixtures.json.content);

  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await page.waitForTimeout(200);
  await server.reload();
  await page.waitForTimeout(200);

  const actualContent = await page.$("#content").then((el) => el?.textContent());

  test.expect(actualContent).toEqual(fixtures.json.content);
});

const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((isHidden) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => isHidden });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

for (const file of ["data/attachments/trace.html", "other/index.html"]) {
  test(`keeps the current report open when the watcher sees ${file}`, async ({ page }, info) => {
    const root = info.outputPath("reports");
    const changed = join(root, file);
    await mkdir(dirname(changed), { recursive: true });
    await writeFile(join(root, "index.html"), "<body>Current report</body>");
    server = await serve({ port, servePath: root, live: true });
    await page.goto(url + "/#testresult/login");
    await page.evaluate(() => {
      Object.assign(window, {
        allureReportOptions: { reportUuid: "current" },
        __allureLiveReload: (id: string) => {
          document.body.dataset.report = id;
        },
      });
    });

    await writeFile(changed, "<body>Other page</body>");
    await test.expect(page.locator("body")).toHaveAttribute("data-report", "current");
  });
}

test("retries a failed document check on reconnect without a second reload", async ({ page }, info) => {
  const root = info.outputPath("reports");
  const file = join(root, "index.html");
  await mkdir(root, { recursive: true });
  await writeFile(file, "<body>First report</body>");
  server = await serve({ port, servePath: root });
  await page.goto(url);
  await page.evaluate(() => {
    Object.assign(window, { allureReportOptions: { reportUuid: "first" } });
  });
  await writeFile(file, "<body>Next report</body>");
  await page.route(url + "/", (route) => route.abort(), { times: 1 });
  const failed = page.waitForEvent("requestfailed", (request) => request.method() === "HEAD");
  await server.reload();
  await failed;
  await setHidden(page, true);
  await setHidden(page, false);
  await test.expect(page.locator("body")).toHaveText("Next report");
});

for (const singleFile of [false, true]) {
  test(`waits for the rest of the document without a second event (singleFile=${singleFile})`, async ({
    page,
  }, info) => {
    const root = info.outputPath("reports");
    const file = join(root, "index.html");
    await mkdir(root, { recursive: true });
    await writeFile(file, "<body>First report</body>");
    server = await serve({ port, servePath: root });
    await page.goto(url);
    await page.evaluate((embedded) => {
      Object.assign(window, {
        allureReportOptions: { reportUuid: "first" },
        allureReportData: embedded ? {} : undefined,
      });
    }, singleFile);
    await writeFile(file, "<body>Next");
    const partial = page.waitForResponse((res) => res.url() === url + "/");
    if (singleFile) await server.reload({ reportUuid: "first" });
    else await server.reload();
    test.expect((await partial).request().method()).toBe("HEAD");
    await test.expect(page.locator("body")).toHaveText("First report");
    await writeFile(file, "<body>Next report</body>");
    await test.expect(page.locator("body")).toHaveText("Next report");
  });
}

test("does not reload embedded data when only a different page changes", async ({ page }, info) => {
  const root = info.outputPath("reports");
  const file = join(root, "index.html");
  await mkdir(root, { recursive: true });
  await writeFile(file, "<body>First report</body>");
  server = await serve({ port, servePath: root, live: true });
  await page.goto(url);
  await page.evaluate(() => {
    Object.assign(window, { allureReportOptions: { reportUuid: "first" }, allureReportData: {} });
    document.body.dataset.viewer = "first";
  });
  const visits: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) visits.push(request.url());
  });
  await writeFile(join(root, "attachment.html"), "<body>Unrelated</body>");
  await page.waitForFunction(() => localStorage.getItem("__allure_report_live_reload_hash__"));
  await test.expect(page.locator("body")).toHaveAttribute("data-viewer", "first");
  await writeFile(
    file,
    '<script>window.allureReportOptions = { reportUuid: "next" }; window.allureReportData = {};</script><body>Next report</body>',
  );
  await test.expect(page.locator("body")).toHaveText("Next report");
  test.expect(visits).toEqual([url + "/"]);
});

test("ignores an earlier refresh failure while waiting for a new document", async ({ page }, info) => {
  const root = info.outputPath("reports");
  const file = join(root, "index.html");
  await mkdir(root, { recursive: true });
  await writeFile(file, "<body>First report</body>");
  server = await serve({ port, servePath: root });
  await page.goto(url + "/index.html");
  await page.evaluate(() => {
    Object.assign(window, {
      allureReportOptions: { reportUuid: "first" },
      __allureLiveReload: async () => {
        document.body.dataset.refresh = "pending";
        await new Promise((resolve) => window.addEventListener("release", resolve, { once: true }));
        throw new Error("Old data no longer exists");
      },
    });
  });
  await server.reload({ reportUuid: "first" });
  await test.expect(page.locator("body")).toHaveAttribute("data-refresh", "pending");
  await rm(file);
  const missing = page.waitForResponse((res) => res.status() === 404 && res.request().method() === "HEAD");
  await server.reload({ reportUuid: "next" });
  await missing;
  const retry = page.waitForResponse((res) => res.status() === 404);
  await page.evaluate(() => window.dispatchEvent(new Event("release")));
  test.expect((await retry).request().method()).toBe("HEAD");
  await writeFile(file, "<body>Next report</body>");
  await server.reload({ reportUuid: "next" });
  await test.expect(page.locator("body")).toHaveText("Next report");
});

test("keeps a report connected until its replacement is published after a restart", async ({ page }, info) => {
  const root = info.outputPath("reports");
  const file = join(root, "index.html");
  await mkdir(root, { recursive: true });
  await writeFile(file, "<body>First report</body>");
  server = await serve({ port, servePath: root });
  await page.goto(url + "/index.html#testresult/login");
  await page.evaluate(() => {
    Object.assign(window, { allureReportOptions: { reportUuid: "first" }, __allureLiveReload: () => {} });
  });
  await setHidden(page, true);
  await server.stop();
  await rm(file);
  server = await serve({ port, servePath: root });

  const missing = page.waitForResponse(
    (response) => response.url().endsWith("/index.html") && response.status() === 404,
  );
  await setHidden(page, false);
  await missing;
  await test.expect(page.locator("body")).toHaveText("First report");

  // The reload plugin can run even when the report plugin failed to write the first page.
  const unavailable = page.waitForResponse((response) => response.status() === 404);
  await server.reload({ reportUuid: "next" });
  test.expect((await unavailable).request().method()).toBe("HEAD");
  await test.expect(page.locator("body")).toHaveText("First report");

  await writeFile(file, "<body>Next report</body>");
  await server.reload({ reportUuid: "next" });
  await test.expect(page.locator("body")).toHaveText("Next report");
  test.expect(new URL(page.url()).hash).toBe("#testresult/login");
});

test("keeps a live viewer when the watched HTML disappears before its replacement arrives", async ({ page }, info) => {
  const root = info.outputPath("watched");
  const file = join(root, "index.html");
  await mkdir(root, { recursive: true });
  await writeFile(file, "<body>First report</body>");
  server = await serve({ port, servePath: root, live: true });
  await page.goto(url + "/#testresult/login");
  await page.evaluate(() => {
    Object.assign(window, { allureReportOptions: { reportUuid: "first" } });
  });

  // The server can still return a directory listing while index.html is missing.
  const listing = page.waitForResponse(
    (response) => response.url() === url + "/" && response.request().method() === "HEAD",
  );
  await rm(file);
  await listing;
  await test.expect(page.locator("body")).toHaveText("First report");
  await writeFile(file, "<body>Next report</body>");
  await test.expect(page.locator("body")).toHaveText("Next report");
  test.expect(new URL(page.url()).hash).toBe("#testresult/login");
});

test("finishes the pending update before refreshing the same report again", async ({ page }) => {
  server = await serve({ port, servePath });
  await page.goto(url);
  await page.evaluate(() => {
    let calls = 0;
    Object.assign(window, {
      allureReportOptions: { reportUuid: "current" },
      __allureLiveReload: async () => {
        const call = ++calls;
        if (call === 1) {
          document.body.dataset.first = "pending";
          await new Promise((resolve) => window.addEventListener("release", resolve, { once: true }));
        }
        document.body.dataset.completed = (document.body.dataset.completed ?? "") + call;
      },
    });
  });
  await server.reload({ reportUuid: "current" });
  await test.expect(page.locator("body")).toHaveAttribute("data-first", "pending");
  const hash = await page.evaluate(() => localStorage.getItem("__allure_report_live_reload_hash__"));
  await server.reload({ reportUuid: "current" });
  await page.waitForFunction((oldHash) => localStorage.getItem("__allure_report_live_reload_hash__") !== oldHash, hash);
  await page.evaluate(() => window.dispatchEvent(new Event("release")));
  await test.expect(page.locator("body")).toHaveAttribute("data-completed", "12");
});

test("reloads a previous viewer that ignores the changed report id", async ({ page }) => {
  server = await serve({ port, servePath });
  await openSample(page);
  await page.evaluate(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("Storage is disabled");
      },
    });
    Object.assign(window, {
      allureReportOptions: { reportUuid: "first" },
      __allureLiveReload: () => {
        document.body.dataset.liveReload = "handled";
      },
    });
  });
  await server.reload({ reportUuid: "first" });
  await test.expect(page.locator("body")).toHaveAttribute("data-live-reload", "handled");

  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await server.reload({ reportUuid: "second" });
  await test.expect(page.locator("#content")).toHaveText(fixtures.json.content);
});

test("identifies the updated report on both direct and missed updates", async ({ page }) => {
  server = await serve({ port, servePath });
  await page.goto(url);
  await page.evaluate(() => {
    (window as Window & { __allureLiveReload?: (id: string) => void }).__allureLiveReload = (id) => {
      document.body.dataset.report = id;
    };
  });

  await server.reload({ reportUuid: "first" });
  await test.expect(page.locator("body")).toHaveAttribute("data-report", "first");
  await setHidden(page, true);
  await server.reload({ reportUuid: "second:report" });
  await setHidden(page, false);
  await test.expect(page.locator("body")).toHaveAttribute("data-report", "second:report");
  await server.reload();
  await test.expect(page.locator("body")).toHaveAttribute("data-report", "");
});

test("catches up with the reloads missed while the page was hidden", async ({ page }) => {
  server = await serve({ port, servePath, live: false });

  await openSample(page);
  await setHidden(page, true);
  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await server.reload();
  await page.waitForTimeout(200);

  // the page is hidden, so it is not connected to the server and can't be reloaded yet
  test.expect(await page.$("#content").then((el) => el?.textContent())).not.toEqual(fixtures.json.content);

  await setHidden(page, false);
  await page.waitForFunction(
    (content) => document.querySelector("#content")?.textContent === content,
    fixtures.json.content,
  );
});

test("catches up with the reloads missed by the page that was loaded hidden", async ({ page }) => {
  server = await serve({ port, servePath, live: false });

  await page.addInitScript(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  });
  await openSample(page);
  await writeFile(sampleFilePath, JSON.stringify(fixtures.json), "utf8");
  await server.reload();
  await page.waitForTimeout(200);

  test.expect(await page.$("#content").then((el) => el?.textContent())).not.toEqual(fixtures.json.content);

  await setHidden(page, false);
  await page.waitForFunction(
    (content) => document.querySelector("#content")?.textContent === content,
    fixtures.json.content,
  );
});
