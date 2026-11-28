import assert from "node:assert/strict";
import test from "node:test";
import { createNodeFileSystemAdapter } from "@lcode/adapters";
import { createSqliteSessionStore } from "@lcode/adapters/storage";
import type { ToolArtifactStorePort } from "@lcode/contracts";
import { createDynamicWorkflowRunService } from "./dynamic-workflow-run-service.js";

test("revision replay recovers its original admission after the supplemental image expires", async (t) => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  const journal = store.workflowJournalStore();
  t.after(() => store.close());
  let imageAvailable = false;
  const readImage = t.mock.fn(async () => {
    if (!imageAvailable) throw new Error("Image unavailable");
    return { content: "data:image/png;base64,AA==" };
  });
  const owner = "fixture-owner";
  const service = (parentSessionId: string) =>
    createDynamicWorkflowRunService({
      journal,
      parentSessionId,
      fileSystemPort: createNodeFileSystemAdapter(),
      artifactStore: { readToolResultArtifact: readImage } as unknown as ToolArtifactStorePort,
      executionPort: {} as never,
      createActorRuntime: () => {
        throw new Error("Fixture actor is offline");
      },
    });
  const first = service(owner);
  t.after(() => first.close());
  const runId = "original";
  const siteId = "ask#1";
  const ordinal = 1;
  journal.createRun({
    runId,
    parentSessionId: owner,
    cwd: process.cwd(),
    status: "errored",
    caps: { maxConcurrency: 1 },
    spentTokens: 0,
    scriptText: 'const reviewer = agent("reviewer"); return await reviewer.ask("Review");',
  });
  journal.putNode({ runId, siteId, ordinal, kind: "ask", inputHash: "fixture", status: "failed" });
  const image = {
    ref: "lcode-artifact://fixture-image",
    fileName: "image.png",
    mime: "image/png",
    bytes: 1,
  };
  const request = { runId, siteId, ordinal, attachments: [image] };
  assert.deepEqual(await first.reviseAsk!(request), { ok: false, reason: "not_ready" });
  imageAvailable = true;
  const [accepted, concurrent] = await Promise.all([
    first.reviseAsk!(request),
    first.reviseAsk!(request),
  ]);
  assert.ok(accepted.ok, JSON.stringify(accepted));
  assert.deepEqual(accepted.invalidatedSites, [siteId]);
  assert.deepEqual(concurrent, accepted);
  await first.waitForTask(accepted.runId);
  await first.close();
  const events = journal.listEvents(accepted.runId);
  assert.equal(events.filter(({ event }) => event.type === "run-started").length, 1);
  imageAvailable = false;
  const readsAtAcceptance = readImage.mock.callCount();

  const cold = service(owner);
  t.after(() => cold.close());
  assert.deepEqual(await cold.reviseAsk!(request), accepted);
  journal.updateRunStatus(runId, "running");
  assert.deepEqual(await cold.reviseAsk!(request), accepted);
  assert.deepEqual(journal.listEvents(accepted.runId), events);
  assert.equal(readImage.mock.callCount(), readsAtAcceptance);
  const other = service("another-owner");
  t.after(() => other.close());
  assert.deepEqual(await other.reviseAsk!(request), { ok: false, reason: "not_found" });
});
