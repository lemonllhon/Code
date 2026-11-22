import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  emptyPromptLibrary,
  LCODE_PROMPT_LIBRARY_FILE_ENV,
  type PromptLibrary,
} from "@lcode/shared";
import type { CommandEnvelope, ConversationInputIntent } from "@lcode/shared/lcode-protocol-v4";
import { inputIntentMetadata } from "../lcode-protocol-v4/commands/input-intent.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { createV4AdmissionHost } from "./v4-bridge-admission-host.js";

test("ordinary V4 admission freezes the latest Host prompt for the ledger and execution", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "v4-prompt-admission-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "prompt-library.json");
  const replacement = join(directory, "replacement.json");
  const selection = { providerId: "fixture-oauth", modelId: "model-pro" };
  const clientSnapshot = {
    planId: "plan",
    title: "Review",
    promptId: "prompt",
    promptTitle: "Review",
    version: 1,
    content: "Old text",
    selection,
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
        project: "origin",
        promptId: "prompt",
        title: "Review",
        version: null,
        selection,
        isDefault: false,
      },
    ],
    autoApplyDisabledProjects: ["origin"],
  };
  await writeFile(file, JSON.stringify(library));
  const saved: ConversationInputIntent[] = [];
  const context = {
    deps: {
      env: { [LCODE_PROMPT_LIBRARY_FILE_ENV]: file },
      sessionStore: {
        saveSessionInput: async (entry: {
          payload: { conversationInputIntent: ConversationInputIntent };
        }) => {
          saved.push(entry.payload.conversationInputIntent);
        },
      },
    },
    sessions: new Map([
      [
        "session",
        {
          taskType: "interactive",
          persistence: "immediate",
          workspace: {
            workspacePath: "worktree",
            workspaceKey: "worktree",
            originWorkspacePath: "origin",
          },
          traceContext: {},
        },
      ],
    ]),
    requestClient: async () => ({ projectContext: null }),
    v4Gateway: { getInputRoutingMode: () => "enqueue" },
  } as unknown as LCodeProtocolAgentServerContext;
  const host = createV4AdmissionHost(context);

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

  const queued = await submit("sendText", "queued", false);
  assert.equal(queued.delivery.admitted, "queue");
  assert.equal(queued.promptInstruction?.version, 2);
  assert.equal((await submit("createSession", "first", true)).promptInstruction?.version, 2);
  await writeFile(replacement, JSON.stringify({ ...library, revision: 3, plans: [] }));
  await rename(replacement, file);
  assert.equal((await submit("sendText", "after-removal", true)).promptInstruction, undefined);
  assert.equal(queued.promptInstruction?.content, "New text");
});
