import { story } from "allure-js-commons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { upsertGitlabJobNote } from "../../../src/helpers/gitlab/comments.js";
import type { ReportContext, ReportContextTestReport } from "../../../src/reportContext.js";
import { gitlabEnv, jsonResponse, mockEnv, stubRequest } from "./test-utils.js";

vi.mock("../../../src/utils.js", () => ({
  getEnv: vi.fn(),
}));

const apiToken = "supplied-token";
const report: ReportContextTestReport = {
  name: "Tests | <smoke>",
  plugin: "Awesome",
  href: "awesome/",
  reportPath: "",
  commitSha: "1234567890abcdef1234567890abcdef12345678",
  commitHref:
    "https://gitlab.example.com/group/project/-/merge_requests/7/diffs?commit_id=1234567890abcdef1234567890abcdef12345678",
  ciRunHref: "https://gitlab.example.com/group/project/-/pipelines/99",
  ciRunName: "Tests #99",
  status: "failed",
  duration: 1000,
  stats: { total: 9, passed: 4, failed: 1, broken: 2, skipped: 1, unknown: 1 },
};
const summary: ReportContext = {
  reports: [report],
  totals: {
    duration: 1000,
    stats: { total: 9, passed: 4, failed: 1, broken: 2, skipped: 1, unknown: 1 },
    flags: { new: 2, flaky: 1, retry: 3 },
    resolutions: { issues: 0, muted: 0, accepted: 0 },
  },
  environments: [],
  artifacts: [{ name: "private dump", path: "/tmp/private/dump.zip" }],
};

const mergeRequestEnv = (overrides: Record<string, string> = {}) =>
  gitlabEnv({ CI_MERGE_REQUEST_IID: "7", CI_MERGE_REQUEST_PROJECT_ID: "1", ...overrides });

const marker = (pipelineId: string, jobId: string, encodedJobName = "dGVzdHM=") =>
  `<!-- allure-gitlab-summary:v1:${encodedJobName}:${pipelineId}:${jobId} -->`;

const noteBody = (pipelineId: string, jobId: string, text = "old", encodedJobName = "dGVzdHM=") =>
  `${marker(pipelineId, jobId, encodedJobName)}\n${text}`;

const notesPath = (page: number) =>
  `https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes?per_page=100&page=${page}`;

const notesResponse = (notes: unknown, nextPage = "") =>
  jsonResponse(notes, { headers: { "content-type": "application/json", "x-next-page": nextPage } });

const requestBody = (body: unknown) => (body as { body: string }).body;

const withReportLinks = (counts: [number, number, number], reportUrl: string) => {
  const filters = ["transition=new", "flaky=true", "retry=true"];
  const cells = counts.map((count, index) =>
    count === 0 ? count : `<a href="${reportUrl}?${filters[index]}">${count}</a>`,
  );

  return `| ${cells.join(" | ")} |`;
};

beforeEach(async () => {
  await story("gitlab comments");
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("upsertGitlabJobNote", () => {
  it("creates an owned MR note containing the shared summary and report links", async () => {
    mockEnv(
      mergeRequestEnv({
        CI_COMMIT_SHA: "1234567890abcdef1234567890abcdef12345678",
        CI_PROJECT_URL: "https://gitlab.example.com/group/project",
        CI_PIPELINE_URL: "https://gitlab.example.com/group/project/-/pipelines/100",
      }),
    );
    const { calls } = stubRequest((call) => {
      if (call.method === "GET" && call.url === notesPath(1)) {
        return notesResponse([]);
      }

      if (
        call.method === "POST" &&
        call.url === "https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes"
      ) {
        return jsonResponse({ id: 10, body: requestBody(call.body) });
      }

      throw new Error("unexpected request");
    });

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${notesPath(1)}`,
      "POST https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes",
    ]);
    const body = requestBody(calls[1].body);
    expect(body).toMatch(/^<!-- allure-gitlab-summary:v1:dGVzdHM=:100:1000 -->\n# Allure Report Summary\n/);
    expect(body).toContain("| Environment | Duration | Stats | New | Flaky | Retry |");
    expect(body).toContain("| All tests | 1s |");
    expect(body).toContain(withReportLinks([2, 1, 3], "https://reports.example/run/index.html"));
    expect(body).toContain('<a href="https://reports.example/run/index.html">Awesome</a>');
    expect(body).not.toContain("Artifacts used");
    expect(body).not.toContain("/tmp/private");
    expect(body).toContain(
      '**Reports:** <a href="https://reports.example/run/index.html">Awesome</a>\n\n**Context:** *sha* - <a href="https://gitlab.example.com/group/project/-/merge_requests/7/diffs?commit_id=1234567890abcdef1234567890abcdef12345678">12345678</a>, *ci* - <a href="https://gitlab.example.com/group/project/-/pipelines/99">Tests #99</a>',
    );
  });

  it.each([
    { name: "flattened report", overrides: { reportPath: "" }, href: "https://reports.example/run/index.html" },
    {
      name: "nested report",
      overrides: { reportPath: "reports/smoke #1", href: "stale/" },
      href: "https://reports.example/run/reports/smoke%20%231/index.html",
    },
    {
      name: "in-memory relative link",
      overrides: { reportPath: undefined, href: "awesome/index.html" },
      href: "https://reports.example/run/awesome/index.html",
    },
    {
      name: "absolute report link",
      overrides: { href: "https://external.example/report.html" },
      href: "https://external.example/report.html",
    },
    {
      name: "published report",
      overrides: { remoteHref: "https://allure.example/published", href: "https://external.example/report.html" },
      href: "https://allure.example/published",
    },
  ])("resolves the $name without mutating the shared context", async ({ overrides, href }) => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => (call.method === "GET" ? notesResponse([]) : jsonResponse({ id: 10 })));
    const input = { ...summary, reports: [{ ...report, ...overrides }] };
    const original = structuredClone(input);

    await upsertGitlabJobNote({ token: apiToken, summary: input, reportUrl: "https://reports.example/run/index.html" });

    expect(requestBody(calls[1].body)).toContain(`<a href="${href}">Awesome</a>`);
    expect(input).toEqual(original);
  });

  it("renders environments, resolutions and filtered reports with escaped values and working links", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => (call.method === "GET" ? notesResponse([]) : jsonResponse({ id: 10 })));
    await upsertGitlabJobNote({
      token: apiToken,
      reportUrl: "https://reports.example/run/index.html",
      summary: {
        ...summary,
        totals: { ...summary.totals, resolutions: { issues: 1, muted: 0, accepted: 0 } },
        environments: [{ name: "Linux | <smoke>", ...summary.totals }],
        reports: [
          { ...report, reportPath: "awesome" },
          {
            ...report,
            name: "Failed | <tests>",
            filtered: true,
            reportPath: "failed",
            newTests: ["a"],
            flakyTests: [],
            retryTests: ["a"],
          },
          {
            ...report,
            plugin: "TestOps",
            pluginId: "testops",
            remoteHref: "https://testops.example/launch/1",
          },
        ],
      },
    });

    const body = requestBody(calls[1].body);
    expect(body).toContain("| Environment | Duration | Stats | New | Flaky | Retry |");
    expect(body).toContain("Issues: 1");
    expect(body).toContain("| Linux &#124; &lt;smoke&gt; | 1s |");
    expect(body).toContain("**Filtered Reports**");
    expect(body).toContain("| Failed &#124; &lt;tests&gt; | 1s |");
    expect(body).toContain(withReportLinks([1, 0, 1], "https://reports.example/run/failed/index.html"));
    expect(body).toContain('<a href="https://reports.example/run/awesome/index.html">Awesome</a>');
    expect(body).toContain('<a href="https://reports.example/run/failed/index.html">Awesome</a>');
    expect(body).toContain('**Allure TestOps:** <a href="https://testops.example/launch/1">Tests | &lt;smoke&gt;</a>');
  });

  it.each(["href", "remoteHref"] as const)("does not turn an unsafe %s into a clickable link", async (field) => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => (call.method === "GET" ? notesResponse([]) : jsonResponse({ id: 10 })));

    await upsertGitlabJobNote({
      token: apiToken,
      summary: { ...summary, reports: [{ ...report, [field]: "javascript:alert(1)" }] },
      reportUrl: "https://reports.example/run/index.html",
    });

    const body = requestBody(calls[1].body);
    expect(body).toContain("**Reports:** Awesome");
    expect(body).not.toContain("javascript:");
  });

  it("rejects an oversized rendered summary before network I/O", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest(() => jsonResponse({ ok: true }));

    await expect(
      upsertGitlabJobNote({
        token: apiToken,
        reportUrl: "https://reports.example/run/index.html",
        summary: { ...summary, environments: [{ name: "x".repeat(60_001), ...summary.totals }] },
      }),
    ).rejects.toThrow("comment too large");
    expect(calls).toHaveLength(0);
  });

  it("posts with the supplied token", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => (call.method === "GET" ? notesResponse([]) : jsonResponse({ id: 10 })));

    await upsertGitlabJobNote({
      token: "explicit-token",
      summary,
      reportUrl: "https://reports.example/run/index.html",
    });
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
    expect(calls.map((call) => call.headers["private-token"])).toEqual(["explicit-token", "explicit-token"]);
  });

  it("updates the newest owned note with the summary and keeps unrelated notes untouched", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => {
      if (call.method === "GET") {
        return notesResponse([
          { id: 1, body: "<!-- allure -->\nlegacy publisher note" },
          { id: 2, body: noteBody("98", "980", "older") },
          { id: 3, body: noteBody("99", "990", "https://reports.example/old/index.html") },
          { id: 4, body: noteBody("99", "991", "different job", "bGludA==") },
        ]);
      }

      if (
        call.method === "PUT" &&
        call.url === "https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes/3"
      ) {
        return jsonResponse({ id: 3, body: requestBody(call.body) });
      }

      throw new Error("unexpected request");
    });

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${notesPath(1)}`,
      "PUT https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes/3",
    ]);
    const body = requestBody(calls[1].body);
    expect(body).toMatch(/^<!-- allure-gitlab-summary:v1:dGVzdHM=:100:1000 -->\n# Allure Report Summary\n/);
    expect(body).toContain("| All tests | 1s |");
    expect(body).toContain("https://reports.example/run/index.html");
    expect(body).not.toContain("https://reports.example/old/");
  });

  it("keeps the exact-job ownership identity stable across runs within the MR", async () => {
    mockEnv(mergeRequestEnv());
    const first = stubRequest((call) => {
      if (call.method === "GET") {
        return notesResponse([]);
      }

      return jsonResponse({ id: 10, body: requestBody(call.body) });
    });

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/first/index.html" });
    const firstBody = requestBody(first.calls[1].body);
    expect(firstBody).toContain("allure-gitlab-summary:v1:dGVzdHM=:100:1000");

    mockEnv(mergeRequestEnv({ CI_PIPELINE_ID: "101", CI_JOB_ID: "1001" }));
    const second = stubRequest((call) => {
      if (call.method === "GET") {
        return notesResponse([{ id: 10, body: firstBody }]);
      }

      return jsonResponse({ id: 10, body: requestBody(call.body) });
    });

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/second/index.html" });
    const secondBody = requestBody(second.calls[1].body);
    expect(second.calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
    expect(second.calls[1].url).toBe("https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes/10");
    expect(secondBody).toContain("allure-gitlab-summary:v1:dGVzdHM=:101:1001");
    expect([...secondBody.matchAll(/allure-gitlab-summary:v1:/g)]).toHaveLength(1);
  });

  it("creates a separate note when existing owned notes belong to a different exact job name", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => {
      if (call.method === "GET") {
        return notesResponse([{ id: 1, body: noteBody("100", "1000", "lint body", "bGludA==") }]);
      }

      if (call.method === "POST") {
        return jsonResponse({ id: 2, body: requestBody(call.body) });
      }

      throw new Error("unexpected request");
    });

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
    expect(requestBody(calls[1].body)).toContain("allure-gitlab-summary:v1:dGVzdHM=:100:1000");
  });

  it("posts the report URL when CI_JOB_URL is missing", async () => {
    mockEnv(mergeRequestEnv({ CI_JOB_URL: "" }));
    const { calls } = stubRequest((call) => (call.method === "GET" ? notesResponse([]) : jsonResponse({ id: 10 })));

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(requestBody(calls[1].body)).toContain("https://reports.example/run/index.html");
    expect(requestBody(calls[1].body)).toContain("# Allure Report Summary");
  });

  it("encodes marker delimiters, newlines and Unicode in job names without losing rolling ownership", async () => {
    mockEnv(mergeRequestEnv({ CI_JOB_NAME: "tests: -->\n/close 🧪" }));
    const first = stubRequest((call) => (call.method === "GET" ? notesResponse([]) : jsonResponse({ id: 10 })));
    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/first/index.html" });
    const body = requestBody(first.calls[1].body);
    expect(body.split("\n")[0]).toBe("<!-- allure-gitlab-summary:v1:dGVzdHM6IC0tPgovY2xvc2Ug8J+nqg==:100:1000 -->");
    expect(body).not.toContain("\n/close");

    mockEnv(mergeRequestEnv({ CI_JOB_NAME: "tests: -->\n/close 🧪", CI_JOB_ID: "1001" }));
    const second = stubRequest((call) =>
      call.method === "GET" ? notesResponse([{ id: 10, body }]) : jsonResponse({ id: 10 }),
    );
    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/retry/index.html" });
    expect(second.calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
    expect(second.calls[1].url).toBe("https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes/10");
  });

  it("does not adopt malformed markers or markers with an unsupported version", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) =>
      call.method === "GET"
        ? notesResponse([
            { id: 1, body: "<!-- allure-gitlab-summary:v0:dGVzdHM=:99:990 -->\nold version" },
            { id: 2, body: "<!-- allure-gitlab-summary:v1:dGVzdHM=:bad:990 -->\ninvalid ID" },
            { id: 3, body: "<!-- allure-gitlab-summary:v1:dGVzdHM=!:99:990 -->\ninvalid name" },
            { id: 4, body: "text\n<!-- allure-gitlab-summary:v1:dGVzdHM=:99:990 -->\nembedded marker" },
          ])
        : jsonResponse({ id: 10 }),
    );

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
  });

  it("updates an owned note idempotently for the same pipeline and job IDs", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) =>
      call.method === "GET"
        ? notesResponse([{ id: 5, body: noteBody("100", "1000", "same run") }])
        : jsonResponse({ id: 5, body: requestBody(call.body) }),
    );

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
    expect(calls[1].url).toBe("https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes/5");
  });

  it.each([
    ["newer pipeline", noteBody("101", "900")],
    ["newer retry in the same pipeline", noteBody("100", "1001")],
  ])("rejects overwriting a %s note", async (_name, existingBody) => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) =>
      call.method === "GET" ? notesResponse([{ id: 5, body: existingBody }]) : jsonResponse({ ok: true }),
    );

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("newer owned note exists");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("follows complete note pagination and updates a note found on a later page", async () => {
    mockEnv(mergeRequestEnv());
    const unrelated = Array.from({ length: 100 }, (_value, index) => ({ id: index + 1, body: `unrelated ${index}` }));
    const { calls } = stubRequest((call) => {
      if (call.method === "GET" && call.url === notesPath(1)) {
        return notesResponse(unrelated, "2");
      }

      if (call.method === "GET" && call.url === notesPath(2)) {
        return notesResponse([{ id: 200, body: noteBody("99", "990") }]);
      }

      return jsonResponse({ id: 200, body: requestBody(call.body) });
    });

    await upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${notesPath(1)}`,
      `GET ${notesPath(2)}`,
      "PUT https://gitlab.example.com/api/v4/projects/1/merge_requests/7/notes/200",
    ]);
  });

  it("rejects creating a duplicate when the note scan is incomplete after five pages", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => {
      if (call.method === "GET") {
        const page = Number(new URL(call.url).searchParams.get("page"));

        return notesResponse([], page === 5 ? "6" : String(page + 1));
      }

      return jsonResponse({ ok: true });
    });

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("incomplete note scan");
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "GET", "GET", "GET"]);
  });

  it("rejects creating a duplicate when a full note page omits pagination metadata", async () => {
    mockEnv(mergeRequestEnv());
    const fullPage = Array.from({ length: 100 }, (_value, index) => ({ id: index + 1, body: `unrelated ${index}` }));
    const { calls } = stubRequest((call) =>
      call.method === "GET" ? jsonResponse(fullPage) : jsonResponse({ ok: true }),
    );

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("incomplete note scan");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("rejects writing when pagination jumps over an unscanned page", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => {
      if (call.method === "GET") {
        return notesResponse([], "3");
      }

      return jsonResponse({ ok: true });
    });

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("incomplete note scan");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("rejects cross-project merge requests before network I/O", async () => {
    mockEnv(mergeRequestEnv({ CI_MERGE_REQUEST_PROJECT_ID: "2" }));
    const { calls } = stubRequest(() => jsonResponse({ ok: true }));

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("cross-project merge request");
    expect(calls).toHaveLength(0);
  });

  it("rejects before note writes for %s", async () => {
    mockEnv(mergeRequestEnv({ CI_MERGE_REQUEST_IID: "" }));
    const { calls } = stubRequest(() => jsonResponse({ ok: true }));

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("missing merge request");
    expect(calls).toHaveLength(0);
  });

  it("rejects malformed note payloads without writing", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) =>
      call.method === "GET" ? notesResponse([{ id: 1, body: 2 }]) : jsonResponse({ ok: true }),
    );

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toThrow("invalid notes response");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it.each([
    ["lookup", "GET"],
    ["create", "POST"],
    ["update", "PUT"],
  ])("propagates %s request failures", async (_name, failingMethod) => {
    const error = new Error("request failed");
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest((call) => {
      if (call.method === failingMethod) {
        throw error;
      }

      if (call.method === "GET") {
        return notesResponse(failingMethod === "PUT" ? [{ id: 9, body: noteBody("99", "990") }] : []);
      }

      return jsonResponse({ ok: true });
    });

    await expect(
      upsertGitlabJobNote({ token: apiToken, summary, reportUrl: "https://reports.example/run/index.html" }),
    ).rejects.toBe(error);
    expect(calls.some((call) => call.method === failingMethod)).toBe(true);
  });

  it.each(["", "not-a-url", "javascript:alert(1)", "https://user:password@reports.example/run/index.html"])(
    "rejects an invalid or unsafe report URL %j before network I/O",
    async (reportUrl) => {
      mockEnv(mergeRequestEnv());
      const { calls } = stubRequest(() => jsonResponse({ ok: true }));

      await expect(upsertGitlabJobNote({ token: apiToken, summary, reportUrl })).rejects.toThrow(/invalid.*URL/i);
      expect(calls).toHaveLength(0);
    },
  );

  it("rejects oversized comments before scanning notes", async () => {
    mockEnv(mergeRequestEnv());
    const { calls } = stubRequest(() => jsonResponse({ ok: true }));

    await expect(
      upsertGitlabJobNote({
        token: apiToken,
        summary,
        reportUrl: `https://reports.example/${"x".repeat(60_001)}/index.html`,
      }),
    ).rejects.toThrow("comment too large");
    expect(calls).toHaveLength(0);
  });
});
