# Sandbox

Simple sandbox package for testing the workspace packages.

### Fixture timeline

From the repository root, run the notebook example and generate a standalone report.

```sh
yarn allure agent --results-dir packages/sandbox/allure-results --report awesome -- yarn workspace sandbox exec vitest run test/timelineFixtures.spec.ts
```

Open the report printed by the command and select **Timeline**. Under **Host: notebook-demo**, each test has a setup bar for creating its temporary notebook and a teardown bar for removing it. Click either bar to open the corresponding test attempt.
