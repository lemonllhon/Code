import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentRuntime } from "@lcode/core";
import {
  createInMemorySessionEventStore,
  createRootTraceContext,
  createSessionId,
  SessionEventType,
  type Model,
  type ModelRequestPayload,
  type ModelTextRequest,
} from "@lcode/contracts";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  LCODE_PROMPT_LIBRARY_FILE_ENV,
} from "@lcode/shared";
import { createWorkspacePromptPolicyReader } from "./workspace-prompt-policy.js";

test("an open runtime observes atomic settings commits for its own workspace", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "prompt-policy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "prompts.json");
  const env = { [LCODE_PROMPT_LIBRARY_FILE_ENV]: path };
  const first = createWorkspacePromptPolicyReader("remote-a", env)!;
  const second = createWorkspacePromptPolicyReader("remote-b", env)!;
  const api = { providerId: "api", modelId: "model" };
  const oauth = { providerId: "oauth", modelId: "model" };
  assert.deepEqual(await first(api), { enabled: true, instruction: null });
  const prompt = applyPromptLibraryChange(
    emptyPromptLibrary(),
    { kind: "savePrompt", title: "Review", folders: [], content: "Inspect the diff" },
    "review",
  );
  const bound = applyPromptLibraryChange(
    prompt,
    {
      kind: "savePlan",
      project: "remote-a",
      promptId: "review",
      title: "Review",
      selection: oauth,
      version: null,
      makeDefault: false,
    },
    "binding",
  );
  const library = applyPromptLibraryChange(
    bound,
    {
      kind: "setProjectPromptAutoApply",
      project: "remote-a",
      enabled: false,
    },
    "unused",
  );
  await writeFile(path, JSON.stringify(library));
  assert.equal((await first(api)).enabled, false);
  assert.equal((await first(api)).instruction, null);
  assert.equal((await first(oauth)).instruction?.content, "Inspect the diff");
  assert.deepEqual(await second(oauth), { enabled: true, instruction: null });
  const updated = applyPromptLibraryChange(
    library,
    {
      kind: "setProjectPromptAutoApply",
      project: "remote-a",
      enabled: true,
    },
    "unused",
  );
  const replacement = join(directory, "next.json");
  await writeFile(replacement, JSON.stringify(updated));
  await rename(replacement, path);
  assert.equal((await first(api)).enabled, true);
  assert.equal((await first(oauth)).instruction?.content, "Inspect the diff");
});

test(
  "switching a running request sends and records the destination binding",
  { timeout: 10000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "prompt-switch-"));
    const path = join(directory, "prompts.json");
    const api = { providerId: "api:test", modelId: "shared-name" };
    const oauth = { ...api, providerId: "oauth:test" };
    const content = "List the affected tests.";
    let library = applyPromptLibraryChange(
      emptyPromptLibrary(),
      { kind: "savePrompt", title: "Review", folders: [], content },
      "review",
    );
    library = applyPromptLibraryChange(
      library,
      {
        kind: "savePlan",
        project: directory,
        promptId: "review",
        title: "Review",
        selection: api,
        version: null,
        makeDefault: false,
      },
      "binding",
    );
    library = applyPromptLibraryChange(
      library,
      {
        kind: "setProjectPromptAutoApply",
        project: directory,
        enabled: false,
      },
      "unused",
    );
    await writeFile(path, JSON.stringify(library));

    const sessionId = createSessionId();
    const traceContext = createRootTraceContext({ sessionId });
    const eventStore = createInMemorySessionEventStore();
    const readProjectPromptPolicy = createWorkspacePromptPolicyReader(directory, {
      [LCODE_PROMPT_LIBRARY_FILE_ENV]: path,
    })!;
    const started = Promise.withResolvers<void>();
    const requests: { providerId: string; messages: ModelTextRequest["messages"] }[] = [];
    const runtime = new AgentRuntime(
      sessionId,
      {
        workingDirectory: directory,
        workspacePath: directory,
        taskType: "interactive",
        modelStreaming: "off",
        modelSelection: oauth,
        readProjectPromptPolicy,
        compact: { enabled: false },
        memory: { enabled: false },
        mcp: { enabled: false },
        subagents: { enabled: false },
        titleGeneration: { enabled: false },
        toolAllowlist: [],
        nativeSearchEnhancementsEnabled: false,
      },
      {
        eventStore,
        modelFactory: ({ selection }) =>
          ({
            ...selection,
            options: {},
            optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
            properties: {
              contextWindow: 128_000,
              supportsToolCall: true,
              supportsMidConversationSystem: true,
              inputFormat: { supportsText: true },
              outputFormat: { supportsText: true },
            },
            generateText: async (request: ModelTextRequest) => {
              requests.push({ providerId: selection.providerId, messages: request.messages });
              if (selection.providerId === oauth.providerId) {
                started.resolve();
                request.abortSignal?.throwIfAborted();
                await new Promise<never>((_resolve, reject) => {
                  request.abortSignal!.addEventListener(
                    "abort",
                    () => reject(request.abortSignal!.reason),
                    { once: true },
                  );
                });
              }
              return { text: "Done.", finishReason: "stop", usage: {} };
            },
          }) as unknown as Model,
      },
    );
    t.after(async () => {
      runtime.stopActiveForegroundExecution();
      runtime.beginShutdown();
      await rm(directory, { recursive: true, force: true });
    });
    const admission = await runtime.admitPrompt("Review the change", undefined, {
      abortSignal: t.signal,
    });
    if (admission.kind !== "started") assert.fail("input did not start");
    await Promise.race([
      started.promise,
      admission.completion.then(() => assert.fail("initial request did not start")),
    ]);
    assert.equal(
      await runtime.setExecutionFailoverTarget({
        modelSelection: api,
        observedTargets: {
          foregroundExecutionId: runtime.getActiveForegroundExecutionId(),
          backgroundWorkIds: [],
        },
        sourceCommandId: "switch-provider",
        traceContext,
      }),
      "applied",
    );
    await admission.completion;
    assert.deepEqual(
      requests.map((request) => request.providerId),
      [oauth.providerId, api.providerId],
    );
    assert.ok(!JSON.stringify(requests[0]?.messages).includes(content));
    assert.ok(
      requests[1]?.messages.some(
        (message) => message.role === "system" && String(message.content).includes(content),
      ),
    );
    const events = await eventStore.getEvents(sessionId);
    const requestEvent = events.find(
      (event) =>
        event.type === SessionEventType.ModelRequest &&
        (event.payload as ModelRequestPayload).providerId === api.providerId,
    );
    assert.equal(
      (requestEvent?.payload as ModelRequestPayload | undefined)?.promptInstruction?.content,
      content,
    );
  },
);
