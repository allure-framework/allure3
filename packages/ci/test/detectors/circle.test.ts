import { story } from "allure-js-commons";
import { beforeEach, describe, expect, it, type Mock, vi } from "vite-plus/test";

import { circle, getBuildNumber, getJobRunURL } from "../../src/detectors/circle.js";
import { getEnv, parseURLPath } from "../../src/utils.js";

beforeEach(async () => {
  await story("circle");
});
vi.mock("../../src/utils.js", () => ({
  getEnv: vi.fn(),
  parseURLPath: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const mockEnv = (env: Record<string, string>) => {
  (getEnv as Mock).mockImplementation((key: string) => env[key] ?? "");
};

describe("circle", () => {
  describe("pipelineIdentity", () => {
    const jobUuid = "job-1";
    const env = {
      CIRCLE_BUILD_NUM: "37",
      CIRCLE_BUILD_URL: "https://circleci.com/gh/37/repo/37",
      CIRCLE_WORKFLOW_ID: "wf-7",
      CIRCLE_WORKFLOW_JOB_ID: jobUuid,
    };

    it("identifies siblings but separates executions", () => {
      mockEnv(env);
      const first = circle.pipelineIdentity;
      mockEnv({
        ...env,
        CIRCLE_BUILD_NUM: "38",
        CIRCLE_BUILD_URL: "https://circleci.com/gh/37/repo/38/?query=1",
        CIRCLE_WORKFLOW_JOB_ID: "job-2",
      });
      const sibling = circle.pipelineIdentity;
      mockEnv({ ...env, CIRCLE_WORKFLOW_ID: "wf-8" });
      const next = circle.pipelineIdentity;

      expect(sibling).toEqual(first);
      expect(first?.uid).toBe("circle:https%3A%2F%2Fcircleci.com:gh%2F37%2Frepo");
      expect(first?.runUid).toBe("wf-7");
      expect(circle.jobRunUid).toBe(jobUuid);
      expect(next?.uid).toBe(first?.uid);
      expect(next?.runUid).toBeDefined();
      expect(next?.runUid).not.toBe(first?.runUid);
    });

    it.each(["https://other.example.com/gh/37/repo/37", "https://circleci.com/gh/37/other/37"])(
      "isolates scopes for %s",
      (url) => {
        mockEnv(env);
        const first = circle.pipelineIdentity;
        mockEnv({ ...env, CIRCLE_BUILD_URL: url });
        const other = circle.pipelineIdentity;

        expect(other?.uid).toBeDefined();
        expect(other?.uid).not.toBe(first?.uid);
      },
    );

    it("does not guess a pipeline key from a job UUID", () => {
      mockEnv({ ...env, CIRCLE_WORKFLOW_ID: "" });
      const identity = circle.pipelineIdentity;

      expect(identity?.uid).toBe("circle:https%3A%2F%2Fcircleci.com:gh%2F37%2Frepo");
      expect(identity?.runUid).toBeUndefined();
    });

    it.each([
      ["broken", "37"],
      ["https://circleci.com/37", "37"],
      ["https://circleci.com/gh/37/repo/38", "37"],
      ["https://circleci.com/gh/37/repo/37/tests", "37"],
      ["https://circleci.com/gh/37/repo/37", ""],
      ["https://circleci.com/gh/37/repo/tests", "tests"],
    ])("does not guess a pipeline key from %s with build number '%s'", (url, buildNumber) => {
      mockEnv({ ...env, CIRCLE_BUILD_URL: url, CIRCLE_BUILD_NUM: buildNumber });
      const identity = circle.pipelineIdentity;

      expect(identity?.runUid).toBe("wf-7");
      expect(identity?.uid).toBeUndefined();
    });
  });

  describe("getBuildNumber", () => {
    it("should return the correct build number", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });

      expect(getBuildNumber()).toBe("12345");
    });

    it("should return empty string when environment variable is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_NUM") {
          return "";
        }
      });

      expect(getBuildNumber()).toBe("");
    });
  });

  describe("getJobRunURL", () => {
    it("should return the correct job run URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
      });

      expect(getJobRunURL()).toBe("https://circleci.com/gh/myorg/myrepo/12345");
    });

    it("should return empty string when environment variable is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_URL") {
          return "";
        }
      });

      expect(getJobRunURL()).toBe("");
    });
  });

  describe("detected", () => {
    it("should be true when CIRCLECI is set and path is not empty", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLECI") {
          return "true";
        }
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });
      (parseURLPath as Mock).mockReturnValue("gh/myorg/myrepo");

      expect(circle.detected).toBe(true);
    });

    it("should be false when CIRCLECI is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLECI") {
          return "";
        }
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });
      (parseURLPath as Mock).mockReturnValue("gh/myorg/myrepo");

      expect(circle.detected).toBe(false);
    });

    it("should be false when path is empty", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLECI") {
          return "true";
        }
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });
      (parseURLPath as Mock).mockReturnValue("");

      expect(circle.detected).toBe(false);
    });
  });

  describe("repoName", () => {
    it("should return repository name when CIRCLE_PROJECT_REPONAME is set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_PROJECT_REPONAME") {
          return "myrepo";
        }
      });

      expect(circle.repoName).toBe("myrepo");
    });

    it("should return empty string when CIRCLE_PROJECT_REPONAME is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_PROJECT_REPONAME") {
          return "";
        }
      });

      expect(circle.repoName).toBe("");
    });
  });

  describe("jobUID", () => {
    it("should return the correct job UID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });
      (parseURLPath as Mock).mockReturnValue("gh/myorg/myrepo");

      expect(circle.jobUid).toBe("gh/myorg/myrepo");
    });
  });

  describe("jobURL", () => {
    it("should return the correct job URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });

      expect(circle.jobUrl).toBe("https://circleci.com/gh/myorg/myrepo");
    });
  });

  describe("jobName", () => {
    it("should return the correct job name", () => {
      mockEnv({
        CIRCLE_PROJECT_USERNAME: "myorg",
        CIRCLE_USERNAME: "trigger-user",
        CIRCLE_PROJECT_REPONAME: "myrepo",
      });

      expect(circle.jobName).toBe("myorg/myrepo");
    });

    it("should fall back to trigger username when project username is not set", () => {
      mockEnv({
        CIRCLE_USERNAME: "trigger-user",
        CIRCLE_PROJECT_REPONAME: "myrepo",
      });

      expect(circle.jobName).toBe("trigger-user/myrepo");
    });
  });

  describe("jobRunUID", () => {
    it("should return the correct job run UID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_WORKFLOW_JOB_ID") {
          return "12345-abcde-67890";
        }
      });

      expect(circle.jobRunUid).toBe("12345-abcde-67890");
    });
  });

  describe("jobRunURL", () => {
    it("should return the correct job run URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_URL") {
          return "https://circleci.com/gh/myorg/myrepo/12345";
        }
      });

      expect(circle.jobRunUrl).toBe("https://circleci.com/gh/myorg/myrepo/12345");
    });
  });

  describe("jobRunName", () => {
    it("should return the correct job run name", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "CIRCLE_BUILD_NUM") {
          return "12345";
        }
      });

      expect(circle.jobRunName).toBe("12345");
    });
  });

  describe("jobRunBranch", () => {
    it("should return the correct job run branch", () => {
      mockEnv({
        CIRCLE_BRANCH: "main",
      });

      expect(circle.jobRunBranch).toBe("main");
    });

    it("should not map tag builds as branch runs", () => {
      mockEnv({
        CIRCLE_TAG: "v1.0.0",
      });

      expect(circle.jobRunBranch).toBe("");
      expect(circle.sourceBranch).toBeUndefined();
    });
  });

  describe("pullRequestUrl", () => {
    it("should return the associated pull request URL", () => {
      mockEnv({
        CIRCLE_PULL_REQUEST: "https://github.com/myorg/myrepo/pull/123",
      });

      expect(circle.pullRequestUrl).toBe("https://github.com/myorg/myrepo/pull/123");
    });

    it("should fall back to the first associated pull request URL", () => {
      mockEnv({
        CIRCLE_PULL_REQUESTS: "https://github.com/myorg/myrepo/pull/123, https://github.com/myorg/myrepo/pull/124",
      });

      expect(circle.pullRequestUrl).toBe("https://github.com/myorg/myrepo/pull/123");
      expect(circle.pullRequest).toMatchObject({
        id: "123",
        url: "https://github.com/myorg/myrepo/pull/123",
      });
    });
  });

  describe("pullRequest", () => {
    it("should fall back to fork pull request number", () => {
      mockEnv({
        CIRCLE_PR_NUMBER: "123",
      });

      expect(circle.pullRequest).toMatchObject({
        id: "123",
      });
    });
  });
});
