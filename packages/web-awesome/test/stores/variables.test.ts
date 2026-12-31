import * as reportData from "@allurereport/web-commons";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { fetchVariables, variables } from "../../src/stores/variables";

afterEach(() => {
  vi.restoreAllMocks();
  variables.value = { loading: false };
});

it("ignores a late error from the previous environment", async () => {
  const chrome = Promise.withResolvers<unknown>();
  vi.spyOn(reportData, "fetchReportJsonData")
    .mockReturnValueOnce(chrome.promise)
    .mockResolvedValueOnce({ browser: "Firefox" });

  const pending = fetchVariables("chrome");
  await fetchVariables("firefox");
  chrome.reject(new Error("Chrome failed"));
  await pending;

  expect(variables.value).toEqual({ data: { firefox: { browser: "Firefox" } }, loading: false });
});

it("keeps the latest error when an earlier request for the same environment succeeds", async () => {
  const old = Promise.withResolvers<unknown>();
  vi.spyOn(reportData, "fetchReportJsonData")
    .mockReturnValueOnce(old.promise)
    .mockRejectedValueOnce(new Error("Unavailable"));

  const pending = fetchVariables("chrome");
  await fetchVariables("chrome");
  old.resolve({ build: "old" });
  await pending;

  expect(variables.value).toMatchObject({ error: "Unavailable", loading: false });
});

it("keeps loading All until its own response arrives", async () => {
  const all = Promise.withResolvers<unknown>();
  const fetch = vi
    .spyOn(reportData, "fetchReportJsonData")
    .mockResolvedValueOnce({ build: "old" })
    .mockReturnValueOnce(all.promise);

  const old = fetchVariables("chrome");
  const pending = fetchVariables("");
  await old;
  expect(variables.value.loading).toBe(true);
  expect(fetch).toHaveBeenLastCalledWith("widgets/variables.json", { bustCache: true });
  all.resolve({ build: "new" });
  await pending;
  expect(variables.value.data?.[""]).toEqual({ build: "new" });
});
