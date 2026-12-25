import { CiType } from "@allurereport/core-api";
import { story } from "allure-js-commons";
import { beforeEach, describe, expect, it, type Mock, vi } from "vite-plus/test";

import { detect } from "../../src/detect.js";
import {
  azure,
  getBuildID,
  getDefinitionID,
  getProjectID,
  getRootURL,
  isClassicRelease,
} from "../../src/detectors/azure.js";
import { getEnv } from "../../src/utils.js";

beforeEach(async () => {
  await story("azure");
});
vi.mock("../../src/utils.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/utils.js")>()),
  getEnv: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const mockEnv = (env: Record<string, string>) => {
  vi.mocked(getEnv).mockImplementation((key) => env[key] ?? "");
};

describe("azure", () => {
  describe("pipelineIdentity", () => {
    const env = {
      SYSTEM_COLLECTIONURI: "https://dev.azure.com/org/",
      SYSTEM_TEAMPROJECTID: "team",
      SYSTEM_DEFINITIONID: "10",
      BUILD_BUILDID: "42",
    };

    it.each([
      ["build", "BUILD_BUILDID", "azure:https%3A%2F%2Fdev.azure.com%2Forg:team:build:10"],
      ["release", "RELEASE_RELEASEID", "azure:https%3A%2F%2Fdev.azure.com%2Forg:team:release:20"],
    ])("identifies siblings but separates executions for %s", (kind, id, uid) => {
      const pipeline = kind === "release" ? { ...env, RELEASE_DEFINITIONID: "20", RELEASE_RELEASEID: "42" } : env;
      mockEnv({ ...pipeline, SYSTEM_JOBID: "1" });
      const first = azure.pipelineIdentity;
      mockEnv({ ...pipeline, SYSTEM_JOBID: "2" });
      const sibling = azure.pipelineIdentity;
      mockEnv({ ...pipeline, [id]: "43" });
      const next = azure.pipelineIdentity;

      expect(sibling).toEqual(first);
      expect(first).toMatchObject({ uid, runUid: "42" });
      expect(next?.uid).toBe(first?.uid);
      expect(next?.runUid).toBeDefined();
      expect(next?.runUid).not.toBe(first?.runUid);
    });

    it("requires SYSTEM_DEFINITIONID to detect Azure even for a classic release", () => {
      const release = {
        SYSTEM_COLLECTIONURI: "https://dev.azure.com/org/",
        SYSTEM_TEAMPROJECTID: "team",
        RELEASE_DEFINITIONID: "20",
        RELEASE_RELEASEID: "42",
      };
      mockEnv(release);
      const releaseOnly = detect();
      mockEnv({ ...release, SYSTEM_DEFINITIONID: "10" });
      const detected = detect();

      expect(releaseOnly.type).toBe(CiType.Local);
      expect(detected.type).toBe(CiType.Azure);
      expect(detected.pipelineIdentity).toEqual({
        uid: "azure:https%3A%2F%2Fdev.azure.com%2Forg:team:release:20",
        runUid: "42",
      });
    });

    it("isolates scopes by kind even with identical definition and execution IDs", () => {
      mockEnv(env);
      const first = azure.pipelineIdentity;
      mockEnv({ ...env, RELEASE_DEFINITIONID: "10", RELEASE_RELEASEID: "42" });
      const other = azure.pipelineIdentity;

      expect(other?.uid).toBeDefined();
      expect(other?.uid).not.toBe(first?.uid);
    });

    it("does not guess a pipeline key from the artifact build ID when the release ID is missing", () => {
      mockEnv({ ...env, RELEASE_DEFINITIONID: "20" });
      const identity = azure.pipelineIdentity;

      expect(identity?.uid).toBe("azure:https%3A%2F%2Fdev.azure.com%2Forg:team:release:20");
      expect(identity?.runUid).toBeUndefined();
    });

    it("does not guess a pipeline key from the build definition for a release", () => {
      mockEnv({ ...env, RELEASE_RELEASEID: "73" });
      const identity = azure.pipelineIdentity;

      expect(identity?.runUid).toBe("73");
      expect(identity?.uid).toBeUndefined();
    });
  });

  describe("getRootURL", () => {
    it("should return the correct root URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_COLLECTIONURI") {
          return "https://dev.azure.com/organization";
        }
      });

      expect(getRootURL()).toBe("https://dev.azure.com/organization");
    });

    it("should drop the trailing slash Azure always adds", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_COLLECTIONURI") {
          return "https://dev.azure.com/organization/";
        }
      });

      expect(getRootURL()).toBe("https://dev.azure.com/organization");
    });

    it("should return empty string when environment variable is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_COLLECTIONURI") {
          return "";
        }
      });

      expect(getRootURL()).toBe("");
    });
  });

  describe("getBuildID", () => {
    it("should return the correct build ID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_BUILDID") {
          return "12345";
        }
      });

      expect(getBuildID()).toBe("12345");
    });

    it("should return empty string when environment variable is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_BUILDID") {
          return "";
        }
      });

      expect(getBuildID()).toBe("");
    });
  });

  describe("getDefinitionID", () => {
    it("should return the correct definition ID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_DEFINITIONID") {
          return "67890";
        }
      });

      expect(getDefinitionID()).toBe("67890");
    });

    it("should return empty string when environment variable is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_DEFINITIONID") {
          return "";
        }
      });

      expect(getDefinitionID()).toBe("");
    });
  });

  describe("getProjectID", () => {
    it("should return the correct project ID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_TEAMPROJECTID") {
          return "project123";
        }
      });

      expect(getProjectID()).toBe("project123");
    });

    it("should return empty string when environment variable is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_TEAMPROJECTID") {
          return "";
        }
      });

      expect(getProjectID()).toBe("");
    });
  });

  describe("detected", () => {
    it("should be true when SYSTEM_DEFINITIONID is set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_DEFINITIONID") {
          return "67890";
        }
      });

      expect(azure.detected).toBe(true);
    });

    it("should be false when SYSTEM_DEFINITIONID is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_DEFINITIONID") {
          return "";
        }
      });

      expect(azure.detected).toBe(false);
    });
  });

  describe("repoName", () => {
    it("should extract repository name from full path", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_NAME") {
          return "myorg/myrepo";
        }
      });

      expect(azure.repoName).toBe("myrepo");
    });

    it("should return the repository name as-is when no slash present", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_NAME") {
          return "myrepo";
        }
      });

      expect(azure.repoName).toBe("myrepo");
    });

    it("should return empty string when BUILD_REPOSITORY_NAME is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_NAME") {
          return "";
        }
      });

      expect(azure.repoName).toBe("");
    });
  });

  describe("jobUID", () => {
    it("should return the correct job UID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_TEAMPROJECTID") {
          return "project123";
        }

        if (key === "SYSTEM_DEFINITIONID") {
          return "67890";
        }
      });

      expect(azure.jobUid).toBe("project123_67890");
    });
  });

  describe("jobURL", () => {
    it("should return the correct job URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_COLLECTIONURI") {
          return "https://dev.azure.com/organization";
        }

        if (key === "SYSTEM_TEAMPROJECTID") {
          return "project123";
        }

        if (key === "SYSTEM_DEFINITIONID") {
          return "67890";
        }
      });

      expect(azure.jobUrl).toBe("https://dev.azure.com/organization/project123/_build?definitionId=67890");
    });
  });

  describe("jobName", () => {
    it("should return the correct job name", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_DEFINITIONNAME") {
          return "My Azure Build";
        }
      });

      expect(azure.jobName).toBe("My Azure Build");
    });
  });

  describe("jobRunUID", () => {
    it("should return the correct job run UID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_BUILDID") {
          return "12345";
        }
      });

      expect(azure.jobRunUid).toBe("12345");
    });
  });

  describe("jobRunURL", () => {
    it("should return the correct job run URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "SYSTEM_COLLECTIONURI") {
          return "https://dev.azure.com/organization";
        }

        if (key === "SYSTEM_TEAMPROJECTID") {
          return "project123";
        }

        if (key === "BUILD_BUILDID") {
          return "12345";
        }
      });

      expect(azure.jobRunUrl).toBe("https://dev.azure.com/organization/project123/_build/results?buildId=12345");
    });
  });

  describe("jobRunName", () => {
    it("should return the correct job run name", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_BUILDNUMBER") {
          return "20230711.1";
        }
      });

      expect(azure.jobRunName).toBe("20230711.1");
    });
  });

  describe("jobRunBranch", () => {
    it("should return the correct job run branch", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_SOURCEBRANCHNAME") {
          return "main";
        }
      });

      expect(azure.jobRunBranch).toBe("main");
    });

    it("should return the full branch path from Build.SourceBranch", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_SOURCEBRANCH") {
          return "refs/heads/feature/tools";
        }

        if (key === "BUILD_SOURCEBRANCHNAME") {
          return "tools";
        }
      });

      expect(azure.jobRunBranch).toBe("feature/tools");
    });

    it("should not return tag refs as a job run branch", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_SOURCEBRANCH") {
          return "refs/tags/v1.0.0";
        }

        if (key === "BUILD_SOURCEBRANCHNAME") {
          return "v1.0.0";
        }
      });

      expect(azure.jobRunBranch).toBe("");
    });
  });

  describe("pullRequestUrl", () => {
    it("should return the correct pull request URL for GitHub", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "GitHub";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "https://github.com/owner/repo";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTNUMBER") {
          return "123";
        }
      });

      expect(azure.pullRequestUrl).toBe("https://github.com/owner/repo/pull/123");
    });

    it("should return the correct pull request URL for TfsGit", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "TfsGit";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "https://dev.azure.com/organization/project/_git/repo";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTNUMBER") {
          return "456";
        }
      });

      expect(azure.pullRequestUrl).toBe("https://dev.azure.com/organization/project/_git/repo/pullrequest/456");
    });

    it("should return the correct pull request URL for TfsGit using pull request ID", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "TfsGit";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "https://dev.azure.com/organization/project/_git/repo";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTID") {
          return "457";
        }
      });

      expect(azure.pullRequestUrl).toBe("https://dev.azure.com/organization/project/_git/repo/pullrequest/457");
    });

    it("should remove Azure repository URL user info from TfsGit pull request URL", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "TfsGit";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "https://user@dev.azure.com/organization/project/_git/repo";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTID") {
          return "458";
        }
      });

      expect(azure.pullRequestUrl).toBe("https://dev.azure.com/organization/project/_git/repo/pullrequest/458");
    });

    it("should return the correct pull request URL for TfsVersionControl", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "TfsVersionControl";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "https://dev.azure.com/organization/project/_git/repo";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTNUMBER") {
          return "789";
        }
      });

      expect(azure.pullRequestUrl).toBe("https://dev.azure.com/organization/project/_git/repo/pullrequest/789");
    });

    it("should return empty string for other repository providers", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "OtherProvider";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "https://example.com/repo";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTNUMBER") {
          return "123";
        }
      });

      expect(azure.pullRequestUrl).toBe("");
    });

    it("should return empty string when environment variables are not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "BUILD_REPOSITORY_PROVIDER") {
          return "";
        }

        if (key === "SYSTEM_PULLREQUEST_SOURCEREPOSITORYURI") {
          return "";
        }

        if (key === "SYSTEM_PULLREQUEST_PULLREQUESTNUMBER") {
          return "";
        }
      });

      expect(azure.pullRequestUrl).toBe("");
    });
  });

  describe("isClassicRelease", () => {
    it("should return true when RELEASE_RELEASEID is set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "RELEASE_RELEASEID") {
          return "42";
        }
      });

      expect(isClassicRelease()).toBe(true);
    });

    it("should return false when RELEASE_RELEASEID is not set", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "RELEASE_RELEASEID") {
          return "";
        }
      });

      expect(isClassicRelease()).toBe(false);
    });
  });

  describe("classic release pipeline", () => {
    it("should use RELEASE_DEFINITIONNAME for jobName", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "RELEASE_RELEASEID") {
          return "42";
        }

        if (key === "RELEASE_DEFINITIONNAME") {
          return "My Release Definition";
        }
      });

      expect(azure.jobName).toBe("My Release Definition");
    });

    it("should use RELEASE_RELEASEID for jobRunUid", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "RELEASE_RELEASEID") {
          return "42";
        }
      });

      expect(azure.jobRunUid).toBe("42");
    });

    it("should use RELEASE_RELEASEWEBURL for jobRunUrl", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "RELEASE_RELEASEID") {
          return "42";
        }

        if (key === "RELEASE_RELEASEWEBURL") {
          return "https://dev.azure.com/organization/project/_releaseProgress?releaseId=42";
        }
      });

      expect(azure.jobRunUrl).toBe("https://dev.azure.com/organization/project/_releaseProgress?releaseId=42");
    });

    it("should use RELEASE_RELEASENAME for jobRunName", () => {
      (getEnv as Mock).mockImplementation((key: string) => {
        if (key === "RELEASE_RELEASEID") {
          return "42";
        }

        if (key === "RELEASE_RELEASENAME") {
          return "Release-42";
        }
      });

      expect(azure.jobRunName).toBe("Release-42");
    });
  });
});
