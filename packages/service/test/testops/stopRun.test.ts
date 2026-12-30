import { once } from "node:events";
import { createServer } from "node:http";

import { describe, expect, it, vi } from "vite-plus/test";

import { TestOpsClient, stopTestOpsRun } from "../../src/testops/index.js";

const key = { jobUid: "pipeline", jobRunUid: "run" };
const binding = { projectId: 42, jobId: 17, jobRunId: 456, launchId: 987 };
const run = { id: 456, externalId: "run", job: { id: 17 }, launchId: 987 };
const job = { id: 17, projectId: 42, externalId: "pipeline" };

const setup = () => {
  const client = new TestOpsClient({ baseUrl: "https://testops.example/", accessToken: "secret", projectId: "42" });
  const events: string[] = [];
  const details = vi.spyOn(client, "getJobRunDetails").mockImplementation(async (id) => {
    events.push(`run:${id}`);
    return run;
  });
  const parent = vi.spyOn(client, "getJobDetails").mockImplementation(async (id) => {
    events.push(`job:${id}`);
    return job;
  });
  const lookup = vi.spyOn(client, "getJobRunByUid").mockImplementation(async () => {
    events.push("lookup");
    return binding;
  });
  const stop = vi.spyOn(client, "stopJobRun").mockImplementation(async () => {
    events.push("stop");
    return binding;
  });
  const close = vi.spyOn(client, "closeLaunch").mockImplementation(async (id) => {
    events.push(`close:${id}`);
  });
  return { client, events, details, parent, lookup, stop, close };
};

describe("stopTestOpsRun", () => {
  it("keeps the original external key while lookup is pending", async () => {
    const { client, stop } = setup();
    const target = { ...key };

    const operation = stopTestOpsRun(client, target, "passed", false);
    target.jobRunUid = "sibling";
    await operation;

    expect(stop).toHaveBeenCalledWith(key, "passed");
  });

  it.each([{ jobUid: "" }, { jobRunUid: " " }])("rejects blank external IDs %j", async (change) => {
    const { client, lookup } = setup();

    const operation = stopTestOpsRun(client, { ...key, ...change }, "passed", false);

    await expect(operation).rejects.toThrow(/UID/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    ["/api/upload/stop", /confirm stop/i],
    ["/api/launch/987/close", /job run 456 stopped.*closure request failed/i],
  ] as const)("rejects a redirect from %s", async (path, message) => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      request.resume();
      const route = request.url!.split("?")[0];
      requests.push(route);
      if (route === path) response.writeHead(302, { Location: "/login" });
      response.end(JSON.stringify(binding));
    });
    server.listen(0, "0.0.0.0");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing port");
      const client = new TestOpsClient({
        baseUrl: `http://127.0.0.1:${address.port}`,
        accessToken: "secret",
        projectId: "42",
      });

      const operation = stopTestOpsRun(client, key, "passed", true);

      await expect(operation).rejects.toThrow(message);
      expect(requests.at(-1)).toBe(path);
    } finally {
      server.close();
    }
  });

  it("resolves a numeric run outside CI without closing its launch", async () => {
    const { client, events, lookup, stop } = setup();

    const result = await stopTestOpsRun(client, { jobRunId: 456 }, "cancelled", false);

    expect(events).toEqual(["run:456", "job:17", "lookup", "stop"]);
    expect(lookup).toHaveBeenCalledWith(key);
    expect(stop).toHaveBeenCalledWith(key, "cancelled");
    expect(result).toEqual({ jobRunId: 456, launchUrl: client.launchUrlFor(987), closeRequested: false });
  });

  it("stops only the selected sibling and requests closure after confirmation", async () => {
    const { client, events, lookup, stop } = setup();
    const runs = new Map([
      ["run", binding],
      ["sibling", { ...binding, jobRunId: 457 }],
    ]);
    lookup.mockImplementation(async ({ jobRunUid }) => {
      events.push("lookup");
      return runs.get(jobRunUid);
    });

    const result = await stopTestOpsRun(client, key, "failed", true);

    expect(stop).toHaveBeenCalledWith(key, "failed");
    expect(events).toEqual(["lookup", "stop", "close:987"]);
    expect(result.closeRequested).toBe(true);
  });

  it.each([{ id: 457 }, { job: undefined }, { externalId: " " }, { launchId: 0 }])(
    "rejects run details %j",
    async (change) => {
      const { client, details, parent } = setup();
      details.mockResolvedValue({ ...run, ...change });

      const operation = stopTestOpsRun(client, { jobRunId: 456 }, "passed", true);

      await expect(operation).rejects.toThrow(/run/i);
      expect(details).toHaveBeenCalledWith(456);
      expect(parent).not.toHaveBeenCalled();
    },
  );

  it.each([{ id: 18 }, { projectId: 43 }, { externalId: null }])("rejects parent %j", async (change) => {
    const { client, parent, lookup } = setup();
    parent.mockResolvedValue({ ...job, ...change });

    const operation = stopTestOpsRun(client, { jobRunId: 456 }, "passed", true);

    await expect(operation).rejects.toThrow(/job/i);
    expect(parent).toHaveBeenCalledWith(17);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    { ...binding, jobId: 2 ** 53 },
    { ...binding, projectId: 43 },
    { ...binding, jobRunId: 457 },
    { ...binding, launchId: 988 },
  ])("rejects lookup %j before stopping", async (response) => {
    const { client, lookup, stop } = setup();
    lookup.mockResolvedValue(response);

    const operation = stopTestOpsRun(client, { jobRunId: 456 }, "passed", true);

    await expect(operation).rejects.toThrow();
    expect(lookup).toHaveBeenCalledWith(key);
    expect(stop).not.toHaveBeenCalled();
  });

  it.each(["lookup", "stop"] as const)("hides %s errors and halts", async (stage) => {
    const spies = setup();
    spies[stage].mockRejectedValue({ status: 403, message: "secret" });

    const operation = stopTestOpsRun(spies.client, key, "passed", true);

    await expect(operation).rejects.toThrow(/^(?!.*secret).+/);
    expect(spies[stage]).toHaveBeenCalledOnce();
    if (stage === "lookup") expect(spies.stop).not.toHaveBeenCalled();
    expect(spies.close).not.toHaveBeenCalled();
  });

  it.each(["projectId", "jobId", "jobRunId", "launchId"])("rejects a changed %s after stop", async (field) => {
    const { client, stop, close } = setup();
    stop.mockResolvedValue({ ...binding, [field]: 999 });

    const operation = stopTestOpsRun(client, key, "unknown", true);

    await expect(operation).rejects.toThrow();
    expect(close).not.toHaveBeenCalled();
  });

  it("distinguishes rejection of closure from failure to stop", async () => {
    const { client, close } = setup();
    close.mockRejectedValue(new Error("secret"));

    const operation = stopTestOpsRun(client, key, "failed", true);

    await expect(operation).rejects.toThrow(/job run 456 stopped.*closure request failed/i);
  });
});
