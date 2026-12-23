import type { GitProvider, GitPullRequestRef, GitRepositoryRef } from "./gitFlow.js";

export enum CiType {
  Amazon = "amazon",
  Azure = "azure",
  Bitbucket = "bitbucket",
  Circle = "circle",
  Drone = "drone",
  Github = "github",
  Gitlab = "gitlab",
  Jenkins = "jenkins",
  Local = "local",
}

export interface CiDescriptor {
  type: CiType;
  detected: boolean;
  repoName: string;
  jobUid: string;
  jobUrl: string;
  jobName: string;
  jobRunUid: string;
  jobRunUrl: string;
  jobRunName: string;
  jobRunBranch: string;
  /** Stable pipeline scope and execution, independent of individual jobs and attempts. */
  pipelineIdentity?: {
    uid?: string;
    runUid?: string;
  };
  /** Pipeline or workflow containing the CI jobs, preferred over individual job links. */
  pipelineRunName?: string;
  pipelineRunUrl?: string;
  pullRequestName: string;
  pullRequestUrl: string;
  provider?: GitProvider;
  repository?: GitRepositoryRef;
  sourceBranch?: string;
  targetBranch?: string;
  pullRequest?: GitPullRequestRef;
  commitSha?: string;
  commitUrl?: string;
}
