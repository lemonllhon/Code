import assert from "node:assert/strict";
import test from "node:test";
import { projectContextForDefinition } from "../packages/shared/src/domains/workspace-git/projectContext.js";
import { resolveAdmissionProjectContext } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/admission-project-context.js";
import {
  inputIntentMetadata,
  inputIntentMetadataFromQueueItem,
} from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/commands/input-intent.js";
import { buildPersistedConversationInputIntent } from "../apps/lcode-cli/packages/core/src/runtime/methods/input-intent-persistence.js";
import { createV4AdmissionHost } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol/v4-bridge-admission-host.js";

test("admitted project revision survives queue persistence and promotion after project editing", async () => {
  const workspace = { workspacePath: "/web", workspaceKey: "/web" };
  const snapshot = projectContextForDefinition(
    {
      id: "shop",
      name: "Shop",
      revision: 2,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api"],
    },
    workspace,
  );
  let requests = 0;
  const context = {
    sessions: new Map([["chat", { workspace, traceContext: { traceId: "trace" } }]]),
    requestClient: async (_method: string, params: unknown) => {
      requests++;
      assert.deepEqual(params, {
        sessionId: "chat",
        scope: "project-admission",
        projectContext: { version: 1, workspace },
      });
      return { projectContext: structuredClone(snapshot) };
    },
  };
  const projectContext = await resolveAdmissionProjectContext(context as never, "chat");
  const envelope = {
    commandId: "input",
    clientId: "desktop",
    type: "sendText",
    __v4Admission: { admissionSeq: 7, admittedAt: 123, queueItemId: "queue_input", projectContext },
  };
  const intent = inputIntentMetadata(envelope as never, {
    text: "implement",
    requestedDelivery: "queue",
  });
  snapshot.revision = 3;
  snapshot.members.pop();
  const persisted = buildPersistedConversationInputIntent("implement", intent, "queued");
  const promoted = inputIntentMetadataFromQueueItem(persisted as never, "implement");
  assert.equal(promoted.projectContext?.revision, 2);
  assert.equal(promoted.projectContext?.members.length, 2);
  assert.equal(requests, 1, "promotion never resolves a newer project version");
  await assert.rejects(
    resolveAdmissionProjectContext(
      { ...context, requestClient: async () => ({}) } as never,
      "chat",
    ),
    /does not support/,
  );
});

test("editing a historical input freezes current project members while retry keeps its original scope", async () => {
  const old = projectContextForDefinition(
    {
      id: "shop",
      name: "Shop",
      revision: 1,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api"],
    },
    { workspacePath: "/web" },
  );
  const latest = projectContextForDefinition(
    {
      id: "shop",
      name: "Shop",
      revision: 2,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api", "/edge"],
    },
    { workspacePath: "/web" },
  );
  let requests = 0;
  let failRead = false;
  const saved: any[] = [];
  const canonical = {
    intent: {
      sourceCommandId: "original",
      kind: "sendText",
      text: "list members",
      projectContext: old,
    },
  };
  const context = {
    deps: {
      sessionStore: {
        saveSessionInput: async (value: unknown) => {
          saved.push(structuredClone(value));
        },
      },
    },
    sessions: new Map([
      [
        "chat",
        {
          persistence: "immediate",
          workspace: { workspacePath: "/web", workspaceKey: "/web" },
          traceContext: {},
        },
      ],
    ]),
    v4Gateway: {
      resolveRowActionTarget: () => ({ ok: true, editTarget: canonical }),
      getInputRoutingMode: () => "startNow",
    },
    requestClient: async () => {
      requests++;
      if (failRead) throw new Error("project-read-failed");
      return { projectContext: structuredClone(latest) };
    },
  };
  const host = createV4AdmissionHost(context as never);
  for (const type of ["editUserQuery", "retryTurn"] as const) {
    const admission = {
      queueItemId: `queue_${type}`,
      admissionSeq: saved.length + 1,
      admittedAt: 123,
    };
    await host.admitInputCommand!(
      {
        commandId: type,
        clientId: "desktop",
        type,
        sessionId: "chat",
        payload: { target: { rowId: 1, entityId: "message" }, newText: "list members now" },
      } as never,
      "chat",
      admission as never,
    );
    const persisted = saved.at(-1).payload;
    const expected = type === "editUserQuery" ? latest : old;
    assert.deepEqual(persisted.intent.projectContext, expected);
    assert.deepEqual(persisted.conversationInputIntent.projectContext, expected);
    assert.equal(persisted.conversationInputIntent.provenance.sourceCommandId, "original");
  }
  assert.equal(requests, 1, "only a new edited input reads current project settings");
  assert.equal(
    canonical.intent.projectContext.members.length,
    2,
    "historical scope remains immutable",
  );
  failRead = true;
  await assert.rejects(
    host.admitInputCommand!(
      {
        commandId: "failed-edit",
        clientId: "mobile",
        type: "editUserQuery",
        sessionId: "chat",
        payload: { target: { rowId: 1, entityId: "message" }, newText: "list members" },
      } as never,
      "chat",
      { queueItemId: "queue_failed", admissionSeq: 3, admittedAt: 124 } as never,
    ),
    /project-read-failed/,
  );
  assert.equal(saved.length, 2, "failure cannot admit or mutate a historical input");
});
