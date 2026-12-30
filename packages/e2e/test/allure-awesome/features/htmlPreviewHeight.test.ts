import { type Page, expect, test } from "@playwright/test";
import { epic, feature, label, Status, story } from "allure-js-commons";

import { TestResultPage, TreePage } from "../../pageObjects/index.js";
import { type ReportBootstrap, bootstrapReport } from "../utils/index.js";

const cases = [
  { name: "short", height: 50, html: `<body style="margin:0"><div style="height:50px">row</div></body>` },
  {
    name: "half of the viewport",
    height: 150,
    html: `<body style="margin:0"><div style="height:50vh;overflow:hidden">panel</div></body>`,
  },
  {
    name: "viewport minus a gap",
    height: 150,
    html: `<body style="margin:0"><div style="height:calc(100vh - 20px)">panel</div></body>`,
  },
  {
    name: "taller in a low viewport",
    height: 150,
    html: `<style>div{height:50px}@media (max-height:100px){div{height:150px}}</style><body style="margin:0"><div>row</div></body>`,
  },
];

const wide = `<style>::-webkit-scrollbar{width:15px;height:15px}</style><body style="margin:0"><div style="height:50px;width:3000px">row</div></body>`;

const viewportAndWide = [
  { name: "full height and wide", css: "100vh", height: 165 },
  { name: "nearly full height and wide", css: "calc(100vh - 10px)", height: 155 },
].map((document) => ({
  ...document,
  html: `<style>::-webkit-scrollbar{width:15px;height:15px}</style><body style="margin:0"><div style="height:${document.css};width:3000px">panel</div></body>`,
}));

const expandable = `<body style="margin:0"><button style="display:block;height:50px" onclick="more.hidden=!more.hidden">row</button><div id="more" style="height:250px" hidden>more</div></body>`;
const documents = [
  ...cases,
  { name: "expandable", html: expandable },
  { name: "short and wide", html: wide },
  ...viewportAndWide,
  {
    name: "below the frame",
    html: `<body style="margin:0"><div style="height:30px">row</div><div style="position:absolute;top:100%;height:30px">below</div></body>`,
  },
  {
    name: "details",
    html: `<body style="margin:0"><details><summary style="height:50px">row</summary><div style="height:250px">more</div></details></body>`,
  },
];
const markdown = "Short attachment text that fits one line in a wide report and wraps in a narrow one. ".repeat(2);

let bootstrap: ReportBootstrap;

test.beforeAll(async () => {
  bootstrap = await bootstrapReport({
    reportConfig: { name: "HTML preview height" },
    rawTestResults: [
      {
        uuid: "html-preview",
        name: "HTML preview",
        fullName: "html-preview",
        status: Status.PASSED,
        attachments: [
          ...documents.map(({ name }, index) => ({ name, source: `${index}.html`, type: "text/html" })),
          { name: "wrapping", source: "wrapping.md", type: "text/markdown" },
        ],
      },
    ],
    attachments: [
      ...documents.map(({ html }, index) => ({ source: `${index}.html`, content: Buffer.from(html) })),
      { source: "wrapping.md", content: Buffer.from(markdown) },
    ],
  });
});

test.afterAll(async () => {
  await bootstrap?.shutdown();
});

for (const { name, height } of cases) {
  test(`HTML preview of a ${name} document settles at ${height}px`, async ({ page, browserName }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("attachments");
    await story("html preview height");
    await page.route("https://www.googletagmanager.com/**", (route) => route.abort());

    await page.goto(bootstrap.url);
    await new TreePage(page).clickNthLeaf(0);
    await new TestResultPage(page).toggleAttachmentByTitle(name);

    const preview = page.locator('iframe[title="HTML attachment"]');

    await expect(preview).toHaveAttribute("height", String(height));
    await page.waitForTimeout(1000);

    const heightsOfConsecutiveFrames = await preview.evaluate(async (iframe) => {
      const heights = new Set<string | null>();
      for (let frame = 0; frame < 60; frame++) {
        await new Promise(requestAnimationFrame);
        heights.add(iframe.getAttribute("height"));
      }
      return [...heights];
    });

    expect(heightsOfConsecutiveFrames).toEqual([String(height)]);
  });
}

test("HTML preview gets back to its height after expandable content is closed", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await page.route("https://www.googletagmanager.com/**", (route) => route.abort());

  await page.goto(bootstrap.url);
  await new TreePage(page).clickNthLeaf(0);
  await new TestResultPage(page).toggleAttachmentByTitle("expandable");

  const preview = page.locator('iframe[title="HTML attachment"]');
  const toggle = page.frameLocator('iframe[title="HTML attachment"]').getByRole("button", { name: "row" });

  await expect(preview).toHaveAttribute("height", "50");

  for (let round = 0; round < 2; round++) {
    await toggle.click();
    await expect(preview).toHaveAttribute("height", "300");
    await toggle.click();
    await expect(preview).toHaveAttribute("height", "50");
  }
});

const openAttachment = async (page: Page, name: string) => {
  await page.route("https://www.googletagmanager.com/**", (route) => route.abort());
  await page.goto(bootstrap.url);
  await new TreePage(page).clickNthLeaf(0);
  await new TestResultPage(page).toggleAttachmentByTitle(name);
};

test("HTML preview leaves room for the horizontal scrollbar", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "headless Chromium and Firefox show no scrollbar that takes up space");
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "short and wide");

  await expect(page.locator('iframe[title="HTML attachment"]')).toHaveAttribute("height", "65");
});

for (const { name, height } of viewportAndWide) {
  test(`HTML preview of a ${name} document settles at ${height}px`, async ({ page, browserName }) => {
    test.skip(browserName !== "webkit", "headless Chromium and Firefox show no scrollbar that takes up space");
    await label("env", browserName);
    await epic("coverage");
    await feature("attachments");
    await story("html preview height");
    await openAttachment(page, name);

    const preview = page.locator('iframe[title="HTML attachment"]');

    await expect(preview).toHaveAttribute("height", String(height));
    await page.waitForTimeout(1000);
    await expect(preview).toHaveAttribute("height", String(height));
  });
}

test("HTML preview stops growing for a box positioned below the frame", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "below the frame");

  const preview = page.locator('iframe[title="HTML attachment"]');

  await page.waitForTimeout(2000);
  const settled = Number(await preview.getAttribute("height"));
  await page.waitForTimeout(1000);

  expect(settled).toBeLessThan(400);
  await expect(preview).toHaveAttribute("height", String(settled));
});

test("HTML preview ignores the content of closed details", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "details");

  const preview = page.locator('iframe[title="HTML attachment"]');
  const summary = page.frameLocator('iframe[title="HTML attachment"]').locator("summary");

  await expect(preview).toHaveAttribute("height", "50");
  await summary.click();
  await expect(preview).toHaveAttribute("height", "300");
  await summary.click();
  await expect(preview).toHaveAttribute("height", "50");
});

test("Markdown preview follows the text that wraps in a narrower report", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("markdown preview height");
  await openAttachment(page, "wrapping");

  const preview = page.locator('iframe[title="Markdown attachment"]');
  const body = page.frameLocator('iframe[title="Markdown attachment"]').locator("body");
  const contentHeight = () => body.evaluate((element) => Math.ceil(element.getBoundingClientRect().height));

  await expect(preview).toHaveAttribute("height", /\d+/);
  const wide = await contentHeight();
  await page.setViewportSize({ width: 600, height: 720 });

  await expect.poll(contentHeight).toBeGreaterThan(wide);
  await expect.poll(async () => Number(await preview.getAttribute("height"))).toBe(await contentHeight());
});
