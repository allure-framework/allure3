import { expect, test } from "@playwright/test";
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

const expandable = `<body style="margin:0"><button style="display:block;height:50px" onclick="more.hidden=!more.hidden">row</button><div id="more" style="height:250px" hidden>more</div></body>`;
const documents = [...cases, { name: "expandable", html: expandable }];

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
        attachments: documents.map(({ name }, index) => ({ name, source: `${index}.html`, type: "text/html" })),
      },
    ],
    attachments: documents.map(({ html }, index) => ({ source: `${index}.html`, content: Buffer.from(html) })),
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
