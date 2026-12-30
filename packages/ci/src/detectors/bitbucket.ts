import { type CiDescriptor, CiType, GitProvider } from "@allurereport/core-api";

import { pipelinePart, pipelineScope } from "../helpers/pipelineIdentity.js";
import { getEnv } from "../utils.js";

const stripGitSuffix = (url: string): string => url.replace(/\.git\/?$/i, "");

const getRepositoryUrl = (): string => {
  const origin = (getEnv("BITBUCKET_GIT_HTTP_ORIGIN") || "").trim();

  if (!origin) {
    return "";
  }

  try {
    const url = new URL(origin);

    url.username = "";
    url.password = "";
    url.pathname = stripGitSuffix(url.pathname).replace(/\/+$/, "");
    url.search = "";
    url.hash = "";

    return url.toString().replace(/\/$/, "");
  } catch {
    return stripGitSuffix(origin).replace(/\/+$/, "");
  }
};

export const getJobURL = (): string => {
  const origin = getRepositoryUrl();

  return `${origin}/pipelines`;
};

export const bitbucket: CiDescriptor = {
  type: CiType.Bitbucket,

  get detected(): boolean {
    return getEnv("BITBUCKET_PIPELINE_UUID") !== "";
  },

  get repoName(): string {
    return getEnv("BITBUCKET_REPO_SLUG");
  },

  get jobUid(): string {
    return getEnv("BITBUCKET_REPO_FULL_NAME");
  },

  get jobUrl(): string {
    return getJobURL();
  },

  get jobName(): string {
    return getEnv("BITBUCKET_REPO_FULL_NAME");
  },

  get pipelineIdentity() {
    return {
      uid: pipelineScope(this.type, getEnv("BITBUCKET_REPO_FULL_NAME")),
      runUid: pipelinePart(getEnv("BITBUCKET_PIPELINE_UUID")),
    };
  },

  get pipelineRunName() {
    return getEnv("BITBUCKET_BUILD_NUMBER") || this.jobRunUid;
  },

  get pipelineRunUrl() {
    return this.jobRunUid ? this.jobRunUrl : undefined;
  },

  get jobRunUid(): string {
    return getEnv("BITBUCKET_PIPELINE_UUID");
  },

  get jobRunUrl(): string {
    return `${getJobURL()}/results/${this.jobRunUid}`;
  },

  get jobRunName(): string {
    return getEnv("BITBUCKET_PIPELINE_UUID");
  },

  get jobRunBranch(): string {
    return getEnv("BITBUCKET_BRANCH");
  },

  get pullRequestUrl(): string {
    const prId = getEnv("BITBUCKET_PR_ID");

    if (!prId) {
      return "";
    }

    const origin = getRepositoryUrl();

    if (!origin) {
      return "";
    }

    return `${origin}/pull-requests/${prId}`;
  },

  get pullRequestName(): string {
    return "";
  },

  get commitSha() {
    return getEnv("BITBUCKET_COMMIT") || undefined;
  },

  get provider() {
    return GitProvider.Bitbucket;
  },

  get repository() {
    const repositorySlug = getEnv("BITBUCKET_REPO_FULL_NAME");

    return repositorySlug
      ? {
          slug: repositorySlug,
          url: getRepositoryUrl() || undefined,
        }
      : undefined;
  },

  get sourceBranch() {
    return getEnv("BITBUCKET_BRANCH") || this.jobRunBranch || undefined;
  },

  get targetBranch() {
    return getEnv("BITBUCKET_PR_DESTINATION_BRANCH") || undefined;
  },

  get pullRequest() {
    const prId = getEnv("BITBUCKET_PR_ID");

    return prId
      ? {
          id: prId,
          url: this.pullRequestUrl || undefined,
          title: this.pullRequestName || undefined,
        }
      : undefined;
  },
};
