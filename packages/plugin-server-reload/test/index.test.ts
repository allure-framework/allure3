import { story } from "allure-js-commons";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import ServerReloadPlugin from "../src/index.js";

beforeEach(async () => {
  await story("index");
});

const createPlugin = (reload: () => Promise<void>) =>
  new ServerReloadPlugin({
    server: {
      url: "http://example.test",
      port: 80,
      stop: vi.fn(async () => {}),
      reload,
      open: vi.fn(async () => {}),
    },
  });

it("should request a server reload on update", async () => {
  const reload = vi.fn(async () => {});
  const plugin = createPlugin(reload);

  await plugin.update({ reportUuid: "report-1" });

  expect(reload).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledWith({ reportUuid: "report-1" });
});

it("should reject the update when the server reload fails", async () => {
  const error = new Error("reload failed");
  const reload = Promise.reject(error);
  // Mark the mock promise handled so the assertion isolates the result of update().
  void reload.catch(() => {});
  const plugin = createPlugin(() => reload);

  const update = plugin.update();

  await expect(update).rejects.toBe(error);
});
