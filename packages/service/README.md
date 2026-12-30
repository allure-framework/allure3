# Allure Service API

[<img src="https://allurereport.org/public/img/allure-report.svg" height="85px" alt="Allure Report logo" align="right" />](https://allurereport.org "Allure Report")

- Learn more about Allure Report at https://allurereport.org
- 📚 [Documentation](https://allurereport.org/docs/) – discover official documentation for Allure Report
- ❓ [Questions and Support](https://github.com/orgs/allure-framework/discussions/categories/questions-support) – get help from the team and community
- 📢 [Official announcements](https://github.com/orgs/allure-framework/discussions/categories/announcements) – be in touch with the latest updates
- 💬 [General Discussion ](https://github.com/orgs/allure-framework/discussions/categories/general-discussion) – engage in casual conversations, share insights and ideas with the community

---

## TestOps uploads

TestOps plugin configuration is unchanged. Direct users of `@allurereport/service/testops` must choose between the managed upload workflow and individual HTTP calls.

### Managed workflow

Use a fresh client and uploader for each launch, even after a failed start. Pass the upload concurrency limit (1–5, default 1) to the uploader.

```ts
import { TestOpsClient, TestOpsUploader } from "@allurereport/service/testops";

const client = new TestOpsClient({ baseUrl, accessToken, projectId });
const uploader = new TestOpsUploader(client, logger, reopenClosedLaunch, limit);

if (await uploader.startUpload(ci, { launchName, launchTags })) {
  const prepared = await uploader.prepareUploadSession(environment, true);
  if (prepared.ready && prepared.session) {
    const session = prepared.session;
    await uploader.uploadTestResults(results, environments, {
      queueName: "results",
      session: async () => session,
      attachmentsResolver,
      fixturesResolver,
    });
  }
  await uploader.finishUpload(ci, status, autocloseLaunch);
}
```

Pass `launchId` to use an existing launch or `jobRunId` to adopt a job run's launch. Read `started`, `launchId` and `launchUrl` on the uploader. The URL remains available after finalization.

Queued uploads share one retry budget per task: an initial attempt and up to three retries for transient failures, then one more such budget at finalization for deferred work. The transport does not retry those POSTs independently.

### Direct HTTP calls

The client holds no active launch or session. Supply explicit IDs. For example, given an open launch and a CI job:

```ts
const job = await client.getExistingJob(ci);
const run = await client.registerJobRun(ci, { launchId, job });
const binding = run?.jobRunId === undefined ? { launchId } : { jobRunId: run.jobRunId };
const session = await client.createSession(binding, environment);
const remoteIds = await client.postTestResultsChunk(session.id, chunk);
await client.completeJobRun(ci, status);
```

`registerJobRun` returns the server binding or `undefined`. For manual local uploads, skip registration and completion and bind the session to `{ launchId }`. Supply a prepared `TestOpsUploadTestResult[]` chunk; the returned map contains acknowledged UUIDs and remote result IDs. Direct callers handle batching, retries, attachments, fixtures and launch closure themselves.
