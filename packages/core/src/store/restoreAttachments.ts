import type { AttachmentLink, TestFixtureResult, TestStepResult } from "@allurereport/core-api";
import { type AllureStoreDump, type ResultFile, md5 } from "@allurereport/plugin-api";

type AttachmentIndex = ReadonlyMap<string, AttachmentLink[]>;

const remapSteps = (steps: TestStepResult[], ids: Map<string, string>): TestStepResult[] =>
  steps.map((step) => {
    if (step.type === "attachment") {
      const id = ids.get(step.link.id);
      return id ? { ...step, link: { ...step.link, id } } : step;
    }
    return step.steps ? { ...step, steps: remapSteps(step.steps, ids) } : step;
  });

const remapKeys = <T>(
  record: Record<string, T>,
  ids: Map<string, string>,
  rename: (item: T, id: string) => T,
): Record<string, T> => {
  const entries: [string, T][] = [];
  for (const [key, item] of Object.entries(record)) {
    const id = ids.get(key);
    entries.push(id ? [id, rename(item, id)] : [key, item]);
  }
  return Object.fromEntries(entries);
};

const fixtureOwner = (fixture: TestFixtureResult) =>
  JSON.stringify([fixture.type, [...new Set(fixture.testResultIds)].sort()]);

// A reader can reuse a fixture UUID for different tests. Keep both fixtures addressable after the next dump.
const isolateFixtures = (dump: AllureStoreDump, existing: ReadonlyMap<string, TestFixtureResult>) => {
  if (!existing.size) {
    return dump;
  }
  const replacements = new Map<string, string>();
  for (const [id, fixture] of Object.entries(dump.fixtures)) {
    const prior = existing.get(id);
    if (!prior) {
      continue;
    }
    const owner = fixtureOwner(fixture);
    const priorOwner = fixtureOwner(prior);
    if (owner === priorOwner) {
      continue;
    }
    const alias = (key: string, attempt = 0) => md5(JSON.stringify([id, key, attempt]));
    // In a repacked ZIP the previous owner may be the one that was renamed.
    const previousAlias = alias(priorOwner);
    const returning = dump.fixtures[previousAlias];
    if (returning && fixtureOwner(returning) === priorOwner) {
      replacements.set(previousAlias, id);
    }
    let attempt = 0;
    let next: string;
    do {
      next = alias(owner, attempt++);
    } while (Object.hasOwn(dump.fixtures, next) || (existing.has(next) && fixtureOwner(existing.get(next)!) !== owner));
    replacements.set(id, next);
  }
  if (!replacements.size) {
    return dump;
  }
  return {
    ...dump,
    fixtures: remapKeys(dump.fixtures, replacements, (fixture, id) => ({ ...fixture, id })),
    indexAttachmentByFixture: remapKeys(dump.indexAttachmentByFixture ?? {}, replacements, (ids) => ids),
    indexFixturesByTestResult: Object.fromEntries(
      Object.entries(dump.indexFixturesByTestResult ?? {}).map(([test, ids]) => [
        test,
        ids.map((id) => replacements.get(id) ?? id),
      ]),
    ),
  };
};

export type AttachmentRestoreState = {
  attachments: ReadonlyMap<string, AttachmentLink>;
  restoredIds: ReadonlySet<string>;
  testAttachments: AttachmentIndex;
  fixtureAttachments: AttachmentIndex;
  fixtures: ReadonlyMap<string, TestFixtureResult>;
};

export const isolateDumpAttachments = (
  input: AllureStoreDump,
  files: Record<string, ResultFile>,
  { attachments: existing, restoredIds, testAttachments, fixtureAttachments, fixtures }: AttachmentRestoreState,
) => {
  const dump = isolateFixtures(input, fixtures);
  // Only a local unused file can still be waiting for its link. Dumps omit unused bodies.
  const isReserved = (id: string) => {
    const link = existing.get(id);
    return !!link && (link.used || !restoredIds.has(id));
  };

  // Older writers could give several owners one ZIP entry. Assign a separate store ID
  // to each owner on first read, before an update can overwrite another owner's file.
  const sourceByTarget = new Map<string, string>();
  const rewritten = new Set<string>();
  for (const id of dump.globalAttachmentIds ?? []) {
    sourceByTarget.set(id, id);
  }
  for (const [id, link] of Object.entries(dump.attachments)) {
    if (link.used === false && isReserved(id)) {
      rewritten.add(id);
    }
  }

  const remapOwners = <T extends { steps: TestStepResult[] }>(
    results: Record<string, T>,
    index: Record<string, string[]>,
    previous: AttachmentIndex,
  ) => {
    let owners = results;
    let links = index;
    for (const [owner, ids] of Object.entries(index ?? {})) {
      if (!ids.length) {
        continue;
      }
      const old = previous.get(owner);
      const sources = old && new Map(old.map((link) => [link.originalFileName, link.id]));
      const owned = old && new Set(old.map((link) => link.id));
      const replacements = new Map<string, string>();
      let updates = false;
      for (const id of ids.length === 1 ? ids : new Set(ids)) {
        const link = dump.attachments[id];
        if (!link) {
          continue;
        }
        // A repacked dump may use a different ID for the same owner's file.
        const known = link.originalFileName ? sources?.get(link.originalFileName) : undefined;
        let next = known ?? id;
        if (sourceByTarget.has(next) || (isReserved(next) && !owned?.has(next))) {
          let attempt = 0;
          do {
            next = md5(JSON.stringify([id, owner, attempt++]));
          } while (Object.hasOwn(dump.attachments, next) || existing.has(next) || sourceByTarget.has(next));
        }
        sourceByTarget.set(next, id);
        updates ||= owned?.has(next) === true;
        if (next !== id) {
          replacements.set(id, next);
        }
        if (next !== id || link.used === false) {
          rewritten.add(id);
        }
      }
      if (!replacements.size && !updates) {
        continue;
      }
      if (links === index) {
        links = { ...index };
      }
      // The store refreshes existing links in place. Keep repeats within the incoming list.
      links[owner] = ids.map((id) => replacements.get(id) ?? id).filter((id) => !owned?.has(id));
      const result = results[owner];
      if (result?.steps && replacements.size) {
        if (owners === results) {
          owners = { ...results };
        }
        owners[owner] = { ...result, steps: remapSteps(result.steps, replacements) };
      }
    }
    return { owners, links };
  };

  const results = remapOwners(dump.testResults, dump.indexAttachmentByTestResult, testAttachments);
  const fixtureResults = remapOwners(dump.fixtures, dump.indexAttachmentByFixture, fixtureAttachments);
  const indexed = {
    ...dump,
    indexAttachmentByTestResult: results.links,
    indexAttachmentByFixture: fixtureResults.links,
    testResults: results.owners,
    fixtures: fixtureResults.owners,
  };
  if (!rewritten.size) {
    return { dump: indexed, files };
  }

  const attachments = { ...dump.attachments };
  const contents = { ...files };
  for (const id of rewritten) {
    delete attachments[id];
    delete contents[id];
  }
  // Read from the original records so moves can exchange keys or share one source file.
  for (const [target, id] of sourceByTarget) {
    if (!rewritten.has(id)) {
      continue;
    }
    const link = dump.attachments[id];
    if (link.used === false) {
      // An old dump may retain an index after unused metadata replaced the actual file.
      attachments[target] = {
        id: target,
        originalFileName: link.originalFileName,
        name: link.originalFileName,
        ext: link.ext,
        contentType: link.contentType,
        used: true,
        missed: true,
      };
      continue;
    }
    attachments[target] = { ...link, id: target };
    if (Object.hasOwn(files, id)) {
      contents[target] = files[id];
    }
  }
  return { dump: { ...indexed, attachments }, files: contents };
};
