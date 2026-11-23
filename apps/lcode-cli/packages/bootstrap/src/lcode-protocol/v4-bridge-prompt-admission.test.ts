import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RewindStrategy, type TurnInputIntentMetadata } from "@lcode/contracts";
import {
  emptyPromptLibrary,
  LCODE_PROMPT_LIBRARY_FILE_ENV,
  type PromptLibrary,
} from "@lcode/shared";
import type { CommandEnvelope, ConversationInputIntent } from "@lcode/shared/lcode-protocol-v4";
import { inputIntentMetadata } from "../lcode-protocol-v4/commands/input-intent.js";
import { V4CommandExecutor } from "../lcode-protocol-v4/commands/executor.js";
import type {
  V4CommandAdmission,
  V4CommandCoreHost,
  V4SessionRecordView,
} from "../lcode-protocol-v4/commands/types.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { createV4AdmissionHost } from "./v4-bridge-admission-host.js";

test("V4 admission isolates same-source combination prompts for new sends and historical edits", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "v4-prompt-admission-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "prompt-library.json");
  const replacement = join(directory, "replacement.json");
  const selection = { providerId: "fixture-oauth", modelId: "model-pro" };
  const combination = "project-combination:fixture";
  const clientSnapshot = {
    planId: "plan",
    title: "Review",
    promptId: "prompt",
    promptTitle: "Review",
    version: 1,
    content: "Old text",
    selection,
  };
  const basePlan: PromptLibrary["plans"][number] = {
    id: "base-plan",
    project: "origin",
    promptId: "prompt",
    title: "Review",
    version: 1,
    selection,
    isDefault: false,
  };
  const library: PromptLibrary = {
    ...emptyPromptLibrary(),
    revision: 2,
    prompts: [
      {
        id: "prompt",
        title: "Review",
        folders: [],
        versions: [
          { version: 1, content: "Old text" },
          { version: 2, content: "New text" },
        ],
      },
    ],
    plans: [
      {
        id: "plan",
        project: combination,
        promptId: "prompt",
        title: "Review",
        version: null,
        selection,
        isDefault: false,
      },
      basePlan,
    ],
    autoApplyDisabledProjects: ["origin"],
  };
  await writeFile(file, JSON.stringify(library));
  const saved: ConversationInputIntent[] = [];
  const dispatched: TurnInputIntentMetadata[] = [];
  const apiModel = { providerId: "fixture-api", modelId: selection.modelId };
  const historicalPrompt = { ...clientSnapshot, selection: apiModel };
  const historicalRule = {
    directory: "/fixture/checkout",
    memberRoot: "/fixture/checkout",
    path: "/fixture/checkout/AGENTS.md",
    status: "loaded" as const,
    revision: "original-revision",
    content: "Original directory rules",
  };
  const resolution = {
    ok: true,
    messageId: "original",
    editTarget: {
      transcriptMessageId: "original",
      intent: {
        kind: "sendText",
        text: "Original text",
        requestedDelivery: "queue",
        admittedDelivery: "queue",
        sourceCommandId: "original-command",
        modelSelection: apiModel,
        promptInstruction: historicalPrompt,
      },
    },
  };
  const record = {
    taskType: "interactive",
    persistence: "immediate",
    workspace: {
      workspacePath: "worktree",
      workspaceKey: "worktree",
      originWorkspacePath: "origin",
      projectCombinationId: combination,
    },
    traceContext: {},
    app: {
      sessionId: "session",
      readTarget: async () => null,
      runtime: {
        rewindConversationToMessage: async () => ({ strategy: RewindStrategy.ActiveChain }),
      },
      sendInput: async (_input: unknown, options: { intent: TurnInputIntentMetadata }) => {
        dispatched.push(options.intent);
        return { kind: "started_turn", completion: Promise.resolve({ events: [] }) };
      },
    },
  } as unknown as V4SessionRecordView;
  const context = {
    deps: {
      env: { [LCODE_PROMPT_LIBRARY_FILE_ENV]: file },
      sessionStore: {
        messages: async () => [{
          info: { role: "assistant", parentID: "original" },
          parts: [{ type: "step-start", directoryInstructionSnapshots: [historicalRule] }],
        }],
        saveSessionInput: async (entry: {
          payload: { conversationInputIntent: ConversationInputIntent };
        }) => {
          saved.push(entry.payload.conversationInputIntent);
        },
      },
    },
    sessions: new Map([["session", record]]),
    requestClient: async () => ({ projectContext: null }),
    v4Gateway: { getInputRoutingMode: () => "enqueue", resolveRowActionTarget: () => resolution },
  } as unknown as LCodeProtocolAgentServerContext;
  const host = createV4AdmissionHost(context);
  const executor = new V4CommandExecutor({
    ...host,
    getRecord: () => record,
    resolveRowActionTarget: () => resolution,
  } as unknown as V4CommandCoreHost);

  async function submit(
    type: "sendText" | "createSession",
    commandId: string,
    withStalePrompt: boolean,
  ) {
    const input = {
      text: "Review the change",
      modelSelection: selection,
      ...(withStalePrompt ? { promptInstruction: clientSnapshot } : {}),
    };
    const envelope = {
      type,
      commandId,
      clientId: "fixture-client",
      sessionId: type === "createSession" ? null : "session",
      issuedAt: 1,
      payload: type === "createSession" ? { workspaceId: "worktree", firstInput: input } : input,
    } as CommandEnvelope;
    const admission = { admissionSeq: 1, admittedAt: 1, queueItemId: "queue-" + commandId };
    const accepted = await host.admitInputCommand!(envelope, "session", admission);
    assert.ok(accepted);
    assert.deepEqual(saved.at(-1), accepted);
    const live = inputIntentMetadata({ ...envelope, __v4Admission: admission } as CommandEnvelope, {
      ...input,
      requestedDelivery: "queue",
    });
    assert.deepEqual(live.promptInstruction, accepted.promptInstruction);
    return accepted;
  }

  async function resubmit(type: "editUserQuery" | "retryTurn", modelSelection = selection) {
    const target = { rowId: 1, entityId: "original" };
    const envelope: CommandEnvelope = {
      type,
      commandId: "resubmit-" + dispatched.length,
      clientId: "fixture-client",
      sessionId: "session",
      issuedAt: 1,
      payload: type === "editUserQuery" ? { target, newText: "Edited", modelSelection } : { target },
    };
    const admission: V4CommandAdmission = {
      admissionSeq: 2,
      admittedAt: 1,
      queueItemId: "queue-" + envelope.commandId,
    };
    const accepted = await host.admitInputCommand!(envelope, "session", admission);
    assert.ok(accepted);
    await executor.execute(envelope, admission);
    const live = dispatched.at(-1);
    assert.ok(live);
    assert.deepEqual(live.modelSelection, accepted.modelSelection);
    assert.deepEqual(live.promptInstruction, accepted.promptInstruction);
    assert.equal(live.provenance?.sourceCommandId, "original-command");
    return accepted;
  }

  const queued = await submit("sendText", "queued", false);
  assert.equal(queued.delivery.admitted, "queue");
  assert.equal(queued.promptInstruction?.version, 2);
  assert.equal((await submit("createSession", "first", true)).promptInstruction?.version, 2);
  const edited = await resubmit("editUserQuery");
  assert.equal(edited.delivery.admitted, "queue");
  assert.equal(edited.promptInstruction?.content, "New text");
  assert.equal(dispatched.at(-1)?.directoryInstructionSnapshots, undefined);
  assert.equal((await resubmit("editUserQuery", apiModel)).promptInstruction, undefined);
  await writeFile(
    replacement,
    JSON.stringify({ ...library, revision: 3, plans: [basePlan], autoApplyDisabledProjects: [] }),
  );
  await rename(replacement, file);
  assert.equal((await submit("sendText", "after-removal", true)).promptInstruction, undefined);
  assert.equal((await resubmit("editUserQuery")).promptInstruction, undefined);
  assert.deepEqual((await resubmit("retryTurn")).promptInstruction, historicalPrompt);
  assert.deepEqual(dispatched.at(-1)?.directoryInstructionSnapshots, [historicalRule]);
  assert.equal(queued.promptInstruction?.content, "New text");
});
