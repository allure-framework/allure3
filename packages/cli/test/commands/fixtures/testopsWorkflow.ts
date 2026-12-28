import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { json } from "node:stream/consumers";

interface Binding {
  projectId: number;
  jobId: number;
  jobRunId: number;
  launchId: number;
}

const reply = (response: ServerResponse, data: unknown, status = 200) => {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(data));
};

export const startTestOpsWorkflow = async (mode: "shared" | "standalone" | "refused") => {
  const bindings = new Map<string, Binding>();
  const stopEvents: string[] = [];
  let firstRunKey: { jobUid: string; jobRunUid: string } | undefined;
  const sessions = new Map<number, Binding>();
  const results: { name: string; sessionId: number; target: number[] }[] = [];
  const startHints: { autoclose?: boolean }[] = [];
  const registeredLaunchIds: number[] = [];
  const unexpected: string[] = [];
  const calls = { startAttempts: 0, directCreates: 0, stops: 0, progressPolls: 0, explicitCloses: 0 };
  let firstStart: { response: ServerResponse; key: string; timer: NodeJS.Timeout } | undefined;

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url!, "http://localhost");
    const route = `${request.method} ${pathname}`;
    const reject = () => {
      unexpected.push(route);
      reply(response, { message: "Unexpected request" }, 400);
    };

    try {
      if (route === "GET /api/rs/job") {
        const externalId = searchParams.get("externalId");
        if (!externalId || searchParams.get("projectId") !== "42") return reject();
        return bindings.size ? reply(response, { id: 12, externalId }) : reply(response, {}, 404);
      }
      if (route === "POST /api/launch") {
        calls.directCreates++;
        if (mode !== "standalone") return reject();
        request.resume();
        return reply(response, { id: 986 + calls.directCreates });
      }
      if (route === "POST /api/upload/start") {
        const { projectId, job, jobRun, launch } = (await json(request)) as {
          projectId: string;
          job: { uid: string };
          jobRun: { uid: string; id?: number };
          launch: { id?: number; autoclose?: boolean };
        };
        calls.startAttempts++;
        if (projectId !== "42" || !job.uid || !jobRun.uid || jobRun.id !== undefined) return reject();
        if (mode === "standalone") {
          if (launch.id !== 986 + calls.directCreates) return reject();
        } else if (launch.id !== undefined) return reject();
        if (mode === "refused") return reply(response, { message: "Unrelated conflict" }, 409);
        startHints.push({ autoclose: launch.autoclose });
        const key = JSON.stringify([projectId, job.uid, jobRun.uid, launch.id]);
        const binding = bindings.get(key) ?? {
          projectId: 42,
          jobId: 12,
          jobRunId: 456 + bindings.size,
          launchId: launch.id ?? 987 + bindings.size,
        };
        // Neither initial request can finish until both workers have tried to claim the same key.
        if (mode === "shared" && calls.startAttempts === 1) {
          firstRunKey = { jobUid: job.uid, jobRunUid: jobRun.uid };
          firstStart = {
            response,
            key,
            timer: setTimeout(() => {
              firstStart = undefined;
              reject();
            }, 15_000),
          };
          return;
        }
        if (firstStart) {
          clearTimeout(firstStart.timer);
          if (firstStart.key !== key) unexpected.push("Initial worker keys differ");
          bindings.set(firstStart.key, binding);
          reply(firstStart.response, binding);
          firstStart = undefined;
          return reply(response, { message: "Job run is already associated with another launch" }, 409);
        }
        bindings.set(key, binding);
        registeredLaunchIds.push(binding.launchId);
        return reply(response, binding);
      }
      const launch = /^GET \/api\/launch\/(\d+)$/.exec(route);
      if (launch) {
        const id = Number(launch[1]);
        if (![...bindings.values()].some(({ launchId }) => launchId === id)) return reject();
        return reply(response, { id, projectId: 42, closed: false });
      }
      if (route === "POST /api/upload/session") {
        const { jobRunId } = (await json(request)) as { jobRunId: number };
        const binding = [...bindings.values()].find((item) => item.jobRunId === jobRunId);
        if (!binding || searchParams.has("manual")) return reject();
        const id = sessions.size + 1;
        sessions.set(id, binding);
        return reply(response, { id, ...binding });
      }
      if (route === "POST /api/launch/named-env/bulk" || route === "POST /api/launch/category/bulk") {
        const { launchId, items } = (await json(request)) as { launchId: number; items: { externalId: string }[] };
        if (![...bindings.values()].some((binding) => binding.launchId === launchId)) return reject();
        return reply(
          response,
          items.map(({ externalId }, index) => ({ externalId, id: index + 1 })),
        );
      }
      if (route === "POST /api/upload/test-result") {
        const { testSessionId, results: items } = (await json(request)) as {
          testSessionId: number;
          results: { uuid: string; name: string }[];
        };
        const binding = sessions.get(testSessionId);
        if (!binding) return reject();
        return reply(response, {
          results: items.map(({ uuid, name }) => {
            results.push({ name, sessionId: testSessionId, target: [binding.launchId, binding.jobRunId] });
            return { uuid, id: results.length };
          }),
        });
      }
      if (
        route === "POST /api/launch/error/bulk" ||
        route === "POST /api/launch/attachment" ||
        /^POST \/api\/upload\/test-result\/\d+\/attachment$/.test(route)
      ) {
        request.resume();
        return reply(response, {});
      }
      if (mode === "shared") {
        if (route === "GET /api/rs/jobrun/456" && firstRunKey) {
          stopEvents.push("run:456");
          return reply(response, { id: 456, externalId: firstRunKey.jobRunUid, job: { id: 12 }, launchId: 987 });
        }
        if (route === "GET /api/rs/job/12" && firstRunKey) {
          stopEvents.push("job:12");
          return reply(response, { id: 12, projectId: 42, externalId: firstRunKey.jobUid });
        }
        if (route === "GET /api/upload/jobrun") {
          const key = JSON.stringify([
            searchParams.get("projectId"),
            searchParams.get("jobUid"),
            searchParams.get("jobRunUid"),
            undefined,
          ]);
          const binding = bindings.get(key);
          stopEvents.push(`lookup:${binding?.jobRunId ?? "missing"}`);
          return binding ? reply(response, binding) : reply(response, {}, 404);
        }
        if (route === "POST /api/upload/stop") {
          const { projectId, jobUid, jobRunUid, status } = (await json(request)) as Record<string, string>;
          const binding = bindings.get(JSON.stringify([projectId, jobUid, jobRunUid, undefined]));
          if (!binding) return reject();
          calls.stops++;
          stopEvents.push(`stop:${binding.jobRunId}:${status}`);
          return reply(response, binding);
        }
        if (route === "POST /api/launch/987/close") {
          calls.explicitCloses++;
          stopEvents.push("close:987");
          return reply(response, {});
        }
      }
      if (route === "POST /api/upload/stop") calls.stops++;
      else if (/^GET \/api\/launch\/\d+\/progress$/.test(route)) calls.progressPolls++;
      else if (/^POST \/api\/launch\/\d+\/close$/.test(route)) calls.explicitCloses++;
      else return reject();
      if (mode !== "standalone") return reject();
      request.resume();
      return reply(response, { ready: true });
    } catch {
      reject();
    }
  });
  server.listen(0, "0.0.0.0");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing HTTP server port");

  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    calls,
    results,
    startHints,
    registeredLaunchIds,
    stopEvents,
    sessions,
    unexpected,
    async close() {
      clearTimeout(firstStart?.timer);
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
};
