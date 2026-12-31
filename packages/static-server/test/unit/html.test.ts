import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { layer, story } from "allure-js-commons";
import axios, { type AxiosError } from "axios";
import getPort from "get-port";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type AllureStaticServer, serve } from "../../src/index.js";

vi.mock("node:fs/promises", { spy: true });

beforeEach(async () => {
  await story("html");
});

const baseDir = dirname(fileURLToPath(import.meta.url));
const servePath = join(baseDir, "fixtures");

// the reload id contains the id of the server instance, which differs on every run
const withoutReloadId = (html: string) =>
  html.replace(/let lastReloadId = "[^"]*";/, 'let lastReloadId = "<reload-id>";');

let server: AllureStaticServer;
let port: number;

beforeEach(async () => {
  await layer("unit");

  port = await getPort();
  server?.stop();
});

it("returns code 404 when the requested file doesn't exist", async () => {
  server = await serve({ port, servePath });

  try {
    await axios.get(`http://localhost:${port}/404.html`, {
      timeout: 500,
    });
  } catch (err) {
    expect((err as AxiosError).response).toMatchObject({
      status: 404,
    });
  }
});

it("returns index.html file by the full path", async () => {
  server = await serve({ port, servePath });
  const res = await axios.get(`http://localhost:${port}/index.html`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns index.html when an url ends with /, when the file exists", async () => {
  server = await serve({ port, servePath });
  const res = await axios.get(`http://localhost:${port}/`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns page with available files when an url ends with / and index.html doesn't exist", async () => {
  server = await serve({ port, servePath: join(servePath, "withoutIndex") });
  const res = await axios.get(`http://localhost:${port}/`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns page with available files when an url ends with / asd", async () => {
  server = await serve({ port, servePath: join(servePath, "withoutIndex", "baz") });
  const res = await axios.get(`http://localhost:${port}/`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns index.html when an url ends just with word without file extension", async () => {
  server = await serve({ port, servePath });
  const res = await axios.get(`http://localhost:${port}`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns nested/index.html file by the full path", async () => {
  server = await serve({ port, servePath });
  const res = await axios.get(`http://localhost:${port}/nested/index.html`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns nested/index.html when an url ends with /", async () => {
  server = await serve({ port, servePath });
  const res = await axios.get(`http://localhost:${port}/nested/`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

it("returns nested/index.html when an url ends just with word without file extension", async () => {
  server = await serve({ port, servePath });
  const res = await axios.get(`http://localhost:${port}/nested`, {
    timeout: 500,
    headers: {
      "Content-Type": "text/html",
    },
  });

  expect(res.status).toBe(200);
  expect(withoutReloadId(res.data)).toMatchSnapshot();
});

describe("live", () => {
  it("injects live reload script", async () => {
    server = await serve({ port, servePath, live: true });
    const res = await axios.get(`http://localhost:${port}/index.html`, {
      timeout: 500,
      headers: {
        "Content-Type": "text/html",
      },
    });

    expect(res.status).toBe(200);
    expect(withoutReloadId(res.data)).toMatchSnapshot();
  });

  it("retries a changed HTML read once and leaves later updates for sync", async () => {
    server = await serve({ port, servePath });
    const read = vi.mocked(readFile).mockClear();
    const url = `http://localhost:${port}/index.html`;
    const reloadId = (html: string) => html.match(/let lastReloadId = "([^"]*)";/)?.[1];

    for (const body of ["old", "new"]) {
      read.mockImplementationOnce(async () => {
        await server.reload();
        return `<body>${body}</body>`;
      });
    }

    const response = await axios.get<string>(url);
    expect(read).toHaveBeenCalledTimes(2);
    expect(response.data).toContain("<body>new");
    const latest = await axios.get<string>(url);
    expect(read).toHaveBeenCalledTimes(3);
    expect(reloadId(response.data)).toBeTruthy();
    expect(reloadId(response.data)).not.toEqual(reloadId(latest.data));
  });

  it.each([
    ["ENOENT", 404],
    ["EACCES", 500],
  ] as const)("responds to %s when the replacement HTML cannot be read", async (code, status) => {
    server = await serve({ port, servePath });
    const url = `http://localhost:${port}/index.html`;
    vi.mocked(readFile)
      .mockImplementationOnce(async () => {
        await server.reload();
        return "<body>old</body>";
      })
      .mockRejectedValueOnce(Object.assign(new Error(code), { code }));

    await expect(axios.get(url, { timeout: 1000 })).rejects.toMatchObject({ response: { status } });
    await expect(axios.get(url, { timeout: 1000 })).resolves.toMatchObject({ status: 200 });
  });

  it("gives the pages of different server instances different reload ids", async () => {
    const getReloadId = async (instancePort: number) => {
      const res = await axios.get(`http://localhost:${instancePort}/index.html`, { timeout: 500 });

      return (res.data as string).match(/let lastReloadId = "([^"]*)";/)?.[1];
    };
    const secondPort = await getPort();
    const first = await serve({ port, servePath, live: true });
    const second = await serve({ port: secondPort, servePath, live: true });
    const [firstId, secondId] = await Promise.all([getReloadId(port), getReloadId(secondPort)]);

    await Promise.all([first.stop(), second.stop()]);

    expect(firstId).toBeTruthy();
    expect(firstId).not.toEqual(secondId);
  });

  it("doesn't inject live reload script to html with attachment query parameter", async () => {
    server = await serve({ port, servePath, live: true });
    const res = await axios.get(`http://localhost:${port}/index.html?attachment`, {
      timeout: 500,
      headers: {
        "Content-Type": "text/html",
      },
    });

    expect(res.status).toBe(200);
    expect(withoutReloadId(res.data)).toMatchSnapshot();
  });
});
