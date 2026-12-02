import { story } from "allure-js-commons";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import ServerReloadPlugin from "../src/index.js";

beforeEach(async () => {
  await story("index");
});

it("should request a server reload on update", async () => {
  const reload = vi.fn(async () => {});
  const plugin = new ServerReloadPlugin({
    server: {
      url: "http://example.test",
      port: 80,
      stop: vi.fn(async () => {}),
      reload,
      open: vi.fn(async () => {}),
    },
  });

  await plugin.update();

  expect(reload).toHaveBeenCalledTimes(1);
});
