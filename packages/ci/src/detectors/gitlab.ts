import { type CiDescriptor, CiType, GitProvider } from "@allurereport/core-api";

import { parseBuildUrl, pipelineInstance, pipelinePart, pipelineScope } from "../helpers/pipelineIdentity.js";
import { getEnv } from "../utils.js";

const GITLAB_DEFAULT_SERVER_URL = "https://gitlab.com";
const GITLAB_DEFAULT_PAGES_DOMAIN = "gitlab.io";

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, "");

const getMergeRequestProjectUrl = (): string => getEnv("CI_MERGE_REQUEST_PROJECT_URL") || getEnv("CI_PROJECT_URL");

const getSourceRef = (): string | undefined =>
  getEnv("CI_MERGE_REQUEST_SOURCE_BRANCH_NAME") || getEnv("CI_COMMIT_REF_NAME") || undefined;

const getServerUrl = (): string => stripTrailingSlashes(getEnv("CI_SERVER_URL") || GITLAB_DEFAULT_SERVER_URL);

const getRestApiUrl = (): string => stripTrailingSlashes(getEnv("CI_API_V4_URL") || `${getServerUrl()}/api/v4`);

const getGraphqlApiUrl = (): string => {
  const explicit = getEnv("CI_API_GRAPHQL_URL");

  if (explicit) {
    return stripTrailingSlashes(explicit);
  }

  const restApiUrl = getRestApiUrl();

  return restApiUrl.replace(/\/api\/v4$/, "/api/graphql");
};

/**
 * Mirrors how GitLab builds the root namespace URL that serves job artifacts.
 * CI_PAGES_URL can't be used as is: it may point to a unique domain or include the project path,
 * but it is the only variable that carries the protocol, port and namespace position of the Pages server.
 * @see https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/gitlab/pages/url_builder.rb
 */
const getPagesNamespaceUrl = (namespace: string): string => {
  const pagesDomain = getEnv("CI_PAGES_DOMAIN") || GITLAB_DEFAULT_PAGES_DOMAIN;
  const pagesUrl = parseBuildUrl(getEnv("CI_PAGES_URL"));
  const protocol = pagesUrl?.protocol ?? parseBuildUrl(getServerUrl())?.protocol ?? "https:";
  const portSuffix = pagesUrl?.port ? `:${pagesUrl.port}` : "";

  // self-managed instances can serve every namespace from the Pages domain itself
  if (pagesUrl?.hostname === pagesDomain.toLowerCase()) {
    return `${protocol}//${pagesDomain}${portSuffix}/${namespace}`;
  }

  return `${protocol}//${namespace}.${pagesDomain}${portSuffix}`;
};

export type GitlabCiDescriptor = CiDescriptor & {
  projectId: string;
  projectPath: string;
  projectDirectory: string;
  pipelineSource: string;
  ciJobName: string;
  currentJobId: string;
  currentJobUrl: string;
  mergeRequestProjectId: string;
  restApiUrl: string;
  graphqlApiUrl: string;
  ref: string;
  jobArtifactsUrlBase: string;
};

export const gitlab: GitlabCiDescriptor = {
  type: CiType.Gitlab,

  get detected(): boolean {
    return getEnv("GITLAB_CI") !== "";
  },

  get repoName(): string {
    return getEnv("CI_PROJECT_NAME");
  },

  get jobUid(): string {
    return getEnv("CI_PROJECT_ID");
  },

  get jobUrl(): string {
    return `${getEnv("CI_PROJECT_URL")}/pipelines`;
  },

  get jobName(): string {
    return getEnv("CI_PROJECT_NAME");
  },

  get ciJobName(): string {
    return getEnv("CI_JOB_NAME");
  },

  get pipelineIdentity() {
    return {
      uid: pipelineScope(this.type, pipelineInstance(getEnv("CI_SERVER_URL")), this.projectId),
      runUid: pipelinePart(getEnv("CI_PIPELINE_ID")),
    };
  },

  get pipelineName() {
    return getEnv("CI_PIPELINE_NAME");
  },

  get pipelineRunName() {
    return this.pipelineName || getEnv("CI_PIPELINE_ID");
  },

  get pipelineRunUrl() {
    return getEnv("CI_PIPELINE_URL") || undefined;
  },

  get jobRunUid(): string {
    return getEnv("CI_PIPELINE_ID");
  },

  get jobRunUrl(): string {
    return getEnv("CI_PIPELINE_URL");
  },

  get jobRunName(): string {
    return getEnv("CI_PIPELINE_ID");
  },

  get jobRunBranch(): string {
    return getSourceRef() || "";
  },

  get pullRequestUrl(): string {
    const mergeRequestIID = getEnv("CI_MERGE_REQUEST_IID");

    if (!mergeRequestIID) {
      return "";
    }

    const projectUrl = stripTrailingSlashes(getMergeRequestProjectUrl());

    return projectUrl ? `${projectUrl}/-/merge_requests/${mergeRequestIID}` : "";
  },

  get pullRequestName(): string {
    return getEnv("CI_MERGE_REQUEST_TITLE");
  },

  get commitSha() {
    return getEnv("CI_MERGE_REQUEST_SOURCE_BRANCH_SHA") || getEnv("CI_COMMIT_SHA") || undefined;
  },

  get provider() {
    return GitProvider.Gitlab;
  },

  get repository() {
    const projectPath = getEnv("CI_PROJECT_PATH");

    return projectPath
      ? {
          slug: projectPath,
          url: getEnv("CI_PROJECT_URL") || undefined,
        }
      : undefined;
  },

  get sourceBranch() {
    return getSourceRef();
  },

  get targetBranch() {
    return getEnv("CI_MERGE_REQUEST_TARGET_BRANCH_NAME") || undefined;
  },

  get pullRequest() {
    const mergeRequestIid = getEnv("CI_MERGE_REQUEST_IID");

    return mergeRequestIid
      ? {
          id: mergeRequestIid,
          url: this.pullRequestUrl || undefined,
          title: getEnv("CI_MERGE_REQUEST_TITLE") || this.pullRequestName || undefined,
        }
      : undefined;
  },

  get projectId(): string {
    return getEnv("CI_PROJECT_ID");
  },

  get projectPath(): string {
    return getEnv("CI_PROJECT_PATH");
  },

  get projectDirectory(): string {
    return getEnv("CI_PROJECT_DIR");
  },

  get pipelineSource(): string {
    return getEnv("CI_PIPELINE_SOURCE");
  },

  get currentJobId(): string {
    return getEnv("CI_JOB_ID");
  },

  get currentJobUrl(): string {
    return getEnv("CI_JOB_URL");
  },

  get mergeRequestProjectId(): string {
    return getEnv("CI_MERGE_REQUEST_PROJECT_ID");
  },

  get restApiUrl(): string {
    return getRestApiUrl();
  },

  get graphqlApiUrl(): string {
    return getGraphqlApiUrl();
  },

  get ref(): string {
    return getSourceRef() || "";
  },

  get jobArtifactsUrlBase(): string {
    const [namespace, ...projectPath] = getEnv("CI_PROJECT_PATH").split("/");

    return `${getPagesNamespaceUrl(namespace.toLowerCase())}/-/${projectPath.join("/")}/-/jobs/${this.currentJobId}/artifacts`;
  },
};
