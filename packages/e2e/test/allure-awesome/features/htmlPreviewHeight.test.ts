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
const section = (css: string, content: string) =>
  `<style>body{margin:0}button{display:block;height:50px}${css}</style><body><button onclick="panel.classList.toggle('open')">Request details</button><div id="panel" class="panel">${content}</div></body>`;

const sections = [
  {
    name: "collapsed section",
    html: section(
      ".panel{max-height:0;overflow:hidden}.panel.open{max-height:250px}.panel p{height:250px;margin:0}",
      "<p>Expanded content</p>",
    ),
  },
  {
    name: "animated section",
    html: section(
      ".panel{height:0;overflow:hidden;transition:height 0.3s}.panel.open{height:250px}",
      "Expanded content",
    ),
  },
];

const scrollingLog = `<body style="margin:0"><div id="log" style="height:80px;overflow:auto"></div><script>log.innerHTML="<div>Log line</div>".repeat(40)</script></body>`;
const menu = `<style>body{margin:0}button{display:block;height:50px}.menu{position:absolute;top:50px;width:200px;height:200px}</style><body><button onclick="menu.hidden=!menu.hidden">Show menu</button><div id="menu" class="menu" hidden>Menu</div></body>`;
const fullHeightPage = `<style>body{min-height:100vh}</style><body><p>Page content</p></body>`;

const animatedMenu = `<style>body{margin:0}button{display:block;height:50px}.menu{position:absolute;top:50px;height:0;overflow:hidden;transition:height .3s}.menu.open{height:200px}</style><body><button onclick="menu.classList.toggle('open')">Show menu</button><div id="menu" class="menu">Menu</div></body>`;
// each resize of the frame appends the next row, so the content grows by as much as the frame just did
const rows = `<body style="margin:0"><div style="height:200px">head</div><script>let count=0;const add=()=>{if(count<10){count++;document.body.insertAdjacentHTML("afterbegin",'<div style="height:20px">row</div>')}};addEventListener("resize",add);setTimeout(add,800)</script></body>`;
const fadingFullHeightPage = `<style>@keyframes fade{from{opacity:0}}body{min-height:100vh}p{animation:fade 2s}</style><body><p>Page content</p></body>`;
const longAnimation = `<style>@keyframes bar{from{width:0}}body{margin:0}summary{height:50px}i{display:block;height:5px;animation:bar 60s}</style><body><details><summary>row</summary><div style="height:250px">more</div></details><i></i></body>`;
const movingBelow = `<body style="margin:0"><div style="height:30px">row</div><div id="below" style="position:absolute;top:100%;height:30px">below</div><script>setInterval(()=>below.style.height=below.style.height==="30px"?"40px":"30px",100)</script></body>`;
const images = `<body style="margin:0">${[1, 2, 3, 4, 5, 6].map((index) => `<img style="display:block" src="https://preview.test/${index}.svg">`).join("")}</body>`;
const menuOnFullHeightPage = `<style>body{min-height:100vh}button{height:50px}.menu{position:absolute;top:60px;width:100px;height:400px}</style><body><button onclick="menu.hidden=!menu.hidden">Show menu</button><div id="menu" class="menu" hidden>Menu</div></body>`;
const restartingAnimation = `<style>@keyframes grow{from{height:10px}}body{margin:0}div{height:20px}i{display:block;animation:grow .8s}</style><body><div></div><div id="gone" style="height:200px"></div><script>setInterval(()=>{const row=document.querySelector("i");row?.remove();document.querySelector("div").innerHTML="<i></i>"},500);setTimeout(()=>gone.remove(),1500)</script></body>`;
const chasingScript = `<body style="margin:0"><div style="height:50px">row</div><div id="chart" style="position:absolute;top:50px;width:100px"></div><script>const fit=()=>chart.style.height=innerHeight+"px";fit();let timer;addEventListener("resize",()=>{clearTimeout(timer);timer=setTimeout(fit,20)})</script></body>`;

const documents = [
  ...cases,
  { name: "restarting animation", html: restartingAnimation },
  { name: "chart sized after a resize", html: chasingScript },
  { name: "images", html: images },
  { name: "menu on a full-height page", html: menuOnFullHeightPage },
  { name: "animated menu", html: animatedMenu },
  { name: "appended rows", html: rows },
  { name: "fading full-height page", html: fadingFullHeightPage },
  { name: "long animation", html: longAnimation },
  { name: "moving below the frame", html: movingBelow },
  ...sections,
  { name: "scrolling log", html: scrollingLog },
  { name: "menu", html: menu },
  { name: "full-height page", html: fullHeightPage },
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
  // WebKit runs no animation frames in an iframe outside the window, so the preview is measured once it is in view
  await page.locator('iframe[title$="attachment"]').scrollIntoViewIfNeeded();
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

const expectSettled = async (page: Page, height: string) => {
  const preview = page.locator('iframe[title="HTML attachment"]');

  await expect(preview).toHaveAttribute("height", height);
  await page.waitForTimeout(1000);
  await expect(preview).toHaveAttribute("height", height);
};

test("HTML preview of a scrolling log is as tall as its scroll box", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "scrolling log");

  await expect(page.frameLocator('iframe[title="HTML attachment"]').getByText("Log line")).toHaveCount(40);
  await expectSettled(page, "80");
});

const toggled = [
  ...sections.map(({ name }) => ({ name, button: "Request details", open: "300" })),
  { name: "menu", button: "Show menu", open: "250" },
];

for (const { name, button, open } of toggled) {
  test(`HTML preview follows a ${name} that opens and closes`, async ({ page, browserName }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("attachments");
    await story("html preview height");
    await openAttachment(page, name);

    const toggle = page.frameLocator('iframe[title="HTML attachment"]').getByRole("button", { name: button });

    await expectSettled(page, "50");

    for (let round = 0; round < 2; round++) {
      await toggle.click();
      await expectSettled(page, open);
      await toggle.click();
      await expectSettled(page, "50");
    }
  });
}

test("HTML preview of a page with a full-height body stops growing", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "full-height page");

  const preview = page.locator('iframe[title="HTML attachment"]');

  await expect(preview).toHaveAttribute("height", /\d+/);
  await page.waitForTimeout(2000);
  const settled = Number(await preview.getAttribute("height"));

  expect(settled).toBeLessThan(300);
  await page.waitForTimeout(1000);
  await expect(preview).toHaveAttribute("height", String(settled));
});

test("HTML preview shrinks once when an animated section closes", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "animated section");

  const preview = page.locator('iframe[title="HTML attachment"]');
  const toggle = page.frameLocator('iframe[title="HTML attachment"]').getByRole("button");

  await expectSettled(page, "50");
  await toggle.click();
  await expectSettled(page, "300");

  const heights = preview.evaluate(
    (iframe) =>
      new Promise<(string | null)[]>((resolve) => {
        const seen: (string | null)[] = [];
        const observer = new MutationObserver(() => seen.push(iframe.getAttribute("height")));
        observer.observe(iframe, { attributeFilter: ["height"] });
        setTimeout(() => {
          observer.disconnect();
          resolve(seen);
        }, 1500);
      }),
  );
  await toggle.click();

  expect(await heights).toEqual(["50"]);
});

test("HTML preview follows a menu that opens with a transition", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "animated menu");

  const toggle = page.frameLocator('iframe[title="HTML attachment"]').getByRole("button");

  await expectSettled(page, "50");
  await toggle.click();
  await expectSettled(page, "250");
  await toggle.click();
  await expectSettled(page, "50");
});

test("HTML preview shows all the rows appended in equal steps", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "appended rows");

  await expectSettled(page, "400");
});

test("HTML preview is not blocked by a long-running animation", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "long animation");

  const summary = page.frameLocator('iframe[title="HTML attachment"]').locator("summary");

  await expectSettled(page, "55");
  await summary.click();
  await expectSettled(page, "305");
  await summary.click();
  await expectSettled(page, "55");
});

for (const name of ["fading full-height page", "moving below the frame"]) {
  test(`HTML preview of a ${name} stops growing`, async ({ page, browserName }) => {
    await label("env", browserName);
    await epic("coverage");
    await feature("attachments");
    await story("html preview height");
    await openAttachment(page, name);

    const preview = page.locator('iframe[title="HTML attachment"]');

    await expect(preview).toHaveAttribute("height", /\d+/);
    await page.waitForTimeout(3000);

    expect(Number(await preview.getAttribute("height"))).toBeLessThan(400);
  });
}

test("HTML preview shows every one of the images that arrive one by one", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await page.route("https://preview.test/**", async (route) => {
    const index = Number(new URL(route.request().url()).pathname.replace(/\D/g, ""));

    await new Promise((resolve) => setTimeout(resolve, index * 33));
    await route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"/>`,
    });
  });
  await openAttachment(page, "images");

  await expectSettled(page, "900");
});

test("HTML preview grows for a menu on a full-height page", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "menu on a full-height page");

  const preview = page.locator('iframe[title="HTML attachment"]');

  await expect(preview).toHaveAttribute("height", /\d+/);
  await page.waitForTimeout(1000);
  await page.frameLocator('iframe[title="HTML attachment"]').getByRole("button").click();

  await expect.poll(async () => Number(await preview.getAttribute("height"))).toBeGreaterThanOrEqual(460);
  await page.waitForTimeout(1000);
  expect(Number(await preview.getAttribute("height"))).toBeLessThan(600);
});

test("HTML preview shrinks while a short size animation keeps restarting", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "restarting animation");

  await expectSettled(page, "20");
});

test("HTML preview stops growing for a chart sized again after each resize", async ({ page, browserName }) => {
  await label("env", browserName);
  await epic("coverage");
  await feature("attachments");
  await story("html preview height");
  await openAttachment(page, "chart sized after a resize");

  const preview = page.locator('iframe[title="HTML attachment"]');

  await expect(preview).toHaveAttribute("height", /\d+/);
  await page.waitForTimeout(3000);

  expect(Number(await preview.getAttribute("height"))).toBeLessThan(600);
});
