import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  createFileSystemError,
  createSessionId,
  modelMessageContentToText,
  type ExecutionPort,
  type FileSystemPort,
  type Model,
  type ModelRequest,
  type ModelSelection,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "../runtime/agent-runtime.js";
import type { AgentRuntimeInternal } from "../runtime/internal.js";

function createLocalTestFileSystemPort(): FileSystemPort {
  const revisionOf = (mtimeMs: number, sizeBytes: number) => ({
    id: `${Math.trunc(mtimeMs)}:${sizeBytes}`,
    mtimeMs,
    sizeBytes,
  });
  return {
    stat: async (req) => {
      const targetPath = typeof req === "string" ? req : req.path;
      try {
        const info = await stat(targetPath);
        const kind = info.isDirectory() ? "directory" : "file";
        return {
          path: targetPath,
          kind,
          sizeBytes: info.size,
          mtimeMs: info.mtimeMs,
          revision: revisionOf(info.mtimeMs, info.size),
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          throw createFileSystemError({
            code: "not_found",
            message: `Not found: ${targetPath}`,
            path: targetPath,
          });
        }
        throw err;
      }
    },
    readTextFile: async (req) => {
      const targetPath = typeof req === "string" ? req : req.path;
      const [content, info] = await Promise.all([readFile(targetPath, "utf8"), stat(targetPath)]);
      return {
        path: targetPath,
        content,
        encoding: "utf8",
        lineEndings: content.includes("\r\n") ? "CRLF" : "LF",
        bytesRead: Buffer.byteLength(content, "utf8"),
        sizeBytes: info.size,
        truncated: false,
        revision: revisionOf(info.mtimeMs, info.size),
      };
    },
    readTextFileRange: async (req) => {
      const [content, info] = await Promise.all([readFile(req.path, "utf8"), stat(req.path)]);
      const allLines = content.split(/\r?\n/u);
      const start = Math.max(0, (req.offset ?? 1) - 1);
      const end = req.limit ? start + req.limit : allLines.length;
      const sliced = allLines.slice(start, end).join("\n");
      return {
        path: req.path,
        content: sliced,
        encoding: "utf8",
        lineEndings: content.includes("\r\n") ? "CRLF" : "LF",
        bytesRead: Buffer.byteLength(sliced, "utf8"),
        sizeBytes: info.size,
        lineCount: allLines.length,
        startLine: start + 1,
        endLine: Math.min(end, allLines.length),
        truncated: end < allLines.length,
        revision: revisionOf(info.mtimeMs, info.size),
      };
    },
    writeTextFile: async (req) => {
      await mkdir(dirname(req.path), { recursive: true });
      await writeFile(req.path, req.content, "utf8");
      const info = await stat(req.path);
      return {
        path: req.path,
        bytesWritten: Buffer.byteLength(req.content, "utf8"),
        revision: revisionOf(info.mtimeMs, info.size),
      };
    },
  } as FileSystemPort;
}

interface CapturedCall {
  modelId: string;
  providerId: string;
  request: ModelRequest;
}

function createScriptedModel(
  selection: ModelSelection,
  onGenerate: (
    request: ModelRequest,
    selection: ModelSelection,
  ) => Promise<{
    text: string;
    toolCalls?: Array<{ id: string; name: string; input: Record<string, unknown> }>;
  }>,
): Model {
  const model: Omit<Model, "streamText"> & { streamText: Model["streamText"] } = {
    providerId: selection.providerId,
    modelId: selection.modelId,
    options: {
      ...(selection.options?.reasoningLevel
        ? { reasoningLevel: selection.options.reasoningLevel }
        : {}),
      ...(selection.options?.speed ? { speed: selection.options.speed } : {}),
    },
    optionSpecs: {
      maxOutputTokens: { max: 8192 },
      reasoningLevel: { values: [] },
    },
    properties: {
      contextWindow: 128_000,
      inputFormat: {
        supportsAudio: false,
        supportsImage: true,
        supportsPdf: true,
        supportsText: true,
        supportsVideo: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    async *streamText() {
      yield {
        type: "finish",
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 2 },
      };
    },
    generateText: async (request) => {
      const response = await onGenerate(request, selection);
      return {
        text: response.text,
        ...(response.toolCalls ? { toolCalls: response.toolCalls } : {}),
        finishReason: response.toolCalls?.length ? "tool-calls" : "stop",
        usage: {
          inputTokens: 120,
          outputTokens: 24,
          totalTokens: 144,
          cacheReadTokens: 100,
        },
      };
    },
  };
  return model;
}

test("fork_context shares byte-identical [tools + system + completed turns] prefix across concurrent Explore and writable subagents while enforcing execution isolation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-fork-kv-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src", "a"), { recursive: true });
  await mkdir(join(root, "src", "b"), { recursive: true });
  await writeFile(join(root, "src", "shared.ts"), "export const SHARED_VERSION = 1;\n", "utf8");
  await writeFile(join(root, "src", "b", "target.ts"), "export const value = 'old';\n", "utf8");

  const capturedCalls: CapturedCall[] = [];
  const executedBashCommands: string[] = [];
  const storedEvents: SessionEvent[] = [];
  const fileSystemPort = createLocalTestFileSystemPort();
  const executionPort: ExecutionPort = {
    run: async (req) => {
      executedBashCommands.push(
        req.command.mode === "shell" ? req.command.command : req.command.program,
      );
      return {
        stdout: "On branch main\nnothing to commit\n",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        exitCode: 0,
        status: "completed",
        timedOut: false,
        cancelled: false,
        startedAt: new Date(1),
        completedAt: new Date(6),
        durationMs: 5,
      };
    },
  };

  let parentStep = 0;
  let exploreToolResultsStep1: string[] = [];
  let exploreToolResultsStep2: string[] = [];
  const exploreStepBySession = new Map<string, number>();
  const writableStepBySession = new Map<string, number>();

  const runtime = new AgentRuntime(
    createSessionId("fork-parent"),
    {
      workingDirectory: root,
      workspacePath: root,
      mode: "yolo",
      modelStreaming: "off",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      titleGeneration: { enabled: false },
      modelSelection: { providerId: "deepseek", modelId: "deepseek-reasoner" },
      subagents: {
        enabled: true,
        outputRootDir: join(root, ".agents-out"),
        builtInModelSelectionOverrides: {},
      },
    },
    {
      fileSystemPort,
      executionPort,
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: storedEvents.length + 1 };
          storedEvents.push(stored);
          return stored;
        },
        getEvents: async () => storedEvents,
      } as never,
      modelFactory: ({ selection }) =>
        createScriptedModel(selection, async (request, activeSelection) => {
          capturedCalls.push({
            providerId: activeSelection.providerId,
            modelId: activeSelection.modelId,
            request: structuredClone(request),
          });
          const allUserText = request.messages
            .filter((msg) => msg.role === "user")
            .map((msg) => modelMessageContentToText(msg.content))
            .join("\n");

          // Child 1: Explore forked subagent
          if (allUserText.includes("Audit module A in read-only mode")) {
            const step = exploreStepBySession.get("explore") ?? 0;
            exploreStepBySession.set("explore", step + 1);
            if (step === 0) {
              return {
                text: "",
                toolCalls: [
                  {
                    id: "exp-write-1",
                    name: "Write",
                    input: {
                      file_path: join(root, "src", "a", "hacked.ts"),
                      content: "should be blocked",
                    },
                  },
                  {
                    id: "exp-bash-mut-1",
                    name: "Bash",
                    input: { command: "rm -rf src/a" },
                  },
                  {
                    id: "exp-nested-agent-1",
                    name: "Agent",
                    input: {
                      description: "Nested fork attempt",
                      prompt: "Should be blocked",
                      fork_context: true,
                    },
                  },
                ],
              };
            }
            if (step === 1) {
              exploreToolResultsStep1 = request.messages
                .slice(-4)
                .map((msg) => `${msg.role}:${modelMessageContentToText(msg.content)}`);
              return {
                text: "",
                toolCalls: [
                  {
                    id: "exp-bash-ro-1",
                    name: "Bash",
                    input: { command: "git status" },
                  },
                ],
              };
            }
            exploreToolResultsStep2 = request.messages
              .slice(-2)
              .map((msg) => `${msg.role}:${modelMessageContentToText(msg.content)}`);
            return { text: "Module A audit complete." };
          }

          // Child 2: Writable forked subagent with writable_paths: ["src/b"]
          if (allUserText.includes("Update src/b/target.ts")) {
            const step = writableStepBySession.get("writable") ?? 0;
            writableStepBySession.set("writable", step + 1);
            if (step === 0) {
              return {
                text: "",
                toolCalls: [
                  {
                    id: "wr-out-of-scope",
                    name: "Write",
                    input: {
                      file_path: join(root, "src", "a", "forbidden.ts"),
                      content: "outside writable_paths",
                    },
                  },
                  {
                    id: "wr-read-in-scope",
                    name: "Read",
                    input: { file_path: join(root, "src", "b", "target.ts") },
                  },
                ],
              };
            }
            if (step === 1) {
              return {
                text: "",
                toolCalls: [
                  {
                    id: "wr-edit-in-scope",
                    name: "Edit",
                    input: {
                      file_path: join(root, "src", "b", "target.ts"),
                      old_string: "export const value = 'old';",
                      new_string: "export const value = 'updated';",
                    },
                  },
                ],
              };
            }
            return { text: "Updated src/b/target.ts cleanly." };
          }

          // Parent steps
          const currentParentStep = parentStep++;
          if (currentParentStep === 0) {
            return {
              text: "",
              toolCalls: [
                {
                  id: "parent-read-1",
                  name: "Read",
                  input: { file_path: join(root, "src", "shared.ts") },
                },
              ],
            };
          }
          if (currentParentStep === 1) {
            return { text: "Shared module inspected; ready for parallel delegation." };
          }
          if (currentParentStep === 2) {
            return {
              text: "",
              toolCalls: [
                {
                  id: "parent-fork-explore",
                  name: "Agent",
                  input: {
                    subagent_type: "Explore",
                    fork_context: true,
                    description: "Audit module A",
                    prompt: "Audit module A in read-only mode",
                  },
                },
                {
                  id: "parent-fork-writable",
                  name: "Agent",
                  input: {
                    subagent_type: "general-purpose",
                    fork_context: true,
                    writable_paths: ["src/b"],
                    description: "Patch module B",
                    prompt: "Update src/b/target.ts",
                  },
                },
              ],
            };
          }
          return { text: "Both forked subagents completed successfully." };
        }),
    },
  );

  const turn1 = await runtime.executeTurn("Read src/shared.ts and summarize.");
  assert.equal(turn1.response, "Shared module inspected; ready for parallel delegation.");

  const callsBeforeTurn2 = capturedCalls.length;
  const turn2 = await runtime.executeTurn("Fan out to audit A and update B.");
  assert.equal(turn2.response, "Both forked subagents completed successfully.");

  const turn2Calls = capturedCalls.slice(callsBeforeTurn2);
  const parentTurn2Step0 = turn2Calls[0];
  assert.ok(parentTurn2Step0, "Expected parent Turn 2 Step 0 model call");

  const childInitialCalls = turn2Calls.filter((call) => {
    const tailText = modelMessageContentToText(call.request.messages.at(-1)?.content ?? "");
    return (
      (tailText.includes("Audit module A in read-only mode") ||
        tailText.includes("Update src/b/target.ts")) &&
      !call.request.messages.some(
        (msg) =>
          msg.role === "assistant" &&
          msg.toolCalls?.some((tc) => tc.id === "exp-write-1" || tc.id === "wr-out-of-scope"),
      )
    );
  });
  assert.equal(childInitialCalls.length, 2, "Expected 2 initial forked child model requests");

  // 1. Matching selections reuse the parent route.
  for (const childCall of childInitialCalls) {
    assert.equal(childCall.providerId, "deepseek");
    assert.equal(childCall.modelId, "deepseek-reasoner");
  }

  // 2. 100% byte-identical wire tools array (including Edit/Write/Agent in Explore child!)
  const parentToolsJson = JSON.stringify(parentTurn2Step0.request.tools);
  const parentToolNames = (parentTurn2Step0.request.tools ?? []).map((tool) => tool.name);
  assert.ok(parentToolNames.includes("Edit") && parentToolNames.includes("Write"));
  assert.ok(parentToolNames.includes("Agent"));
  for (const childCall of childInitialCalls) {
    assert.equal(
      JSON.stringify(childCall.request.tools),
      parentToolsJson,
      "Forked child wire tools schema array must match parent byte-for-byte",
    );
  }

  // 3. 100% byte-identical [system + context_prefix + Turn 1 completed messages] prefix!
  const turn1FinalAssistantIndex = parentTurn2Step0.request.messages.findIndex(
    (msg) =>
      msg.role === "assistant" &&
      modelMessageContentToText(msg.content).includes(
        "Shared module inspected; ready for parallel delegation.",
      ),
  );
  assert.ok(turn1FinalAssistantIndex >= 3, "Expected Turn 1 closing assistant message in prefix");
  const sharedPrefixLength = turn1FinalAssistantIndex + 1;
  const expectedSharedPrefixJson = JSON.stringify(
    parentTurn2Step0.request.messages.slice(0, sharedPrefixLength),
  );

  for (const childCall of childInitialCalls) {
    assert.equal(
      JSON.stringify(childCall.request.messages.slice(0, sharedPrefixLength)),
      expectedSharedPrefixJson,
      "Forked child message prefix up to Turn 1 completion must match parent byte-for-byte",
    );
    // Excluded parent's open in-flight Turn 2 assistant Agent tool_use message!
    assert.equal(
      childCall.request.messages.some(
        (msg) =>
          msg.role === "assistant" && msg.toolCalls?.some((tc) => tc.id === "parent-fork-explore"),
      ),
      false,
      "Forked child must exclude parent's unclosed assistant tool_use message",
    );
  }

  // 4. Execution-layer isolation assertions
  assert.ok(
    exploreToolResultsStep1.some((txt) => /Write.*blocked/i.test(txt)),
    `Expected Write blocked in Explore forked child, got: ${JSON.stringify(exploreToolResultsStep1)}`,
  );
  assert.ok(
    exploreToolResultsStep1.some((txt) => /Bash.*blocked/i.test(txt)),
    `Expected mutating Bash blocked in Explore forked child, got: ${JSON.stringify(exploreToolResultsStep1)}`,
  );
  assert.ok(
    exploreToolResultsStep1.some((txt) => /Agent.*blocked/i.test(txt)),
    `Expected nested Agent blocked in Explore forked child, got: ${JSON.stringify(exploreToolResultsStep1)}`,
  );
  assert.deepEqual(
    executedBashCommands,
    ["git status"],
    `Expected git status to execute, step2=${JSON.stringify(exploreToolResultsStep2)}`,
  );
  const updatedTarget = await readFile(join(root, "src", "b", "target.ts"), "utf8");
  assert.match(updatedTarget, /updated/);
  await assert.rejects(readFile(join(root, "src", "a", "hacked.ts"), "utf8"));
  await assert.rejects(readFile(join(root, "src", "a", "forbidden.ts"), "utf8"));

  // Parent readFileState was NOT polluted by child reads/edits, while subagentEvidenceIndex received observedFiles
  const internalParent = runtime as unknown as AgentRuntimeInternal;
  const parentReadPaths = [...internalParent.readFileState.values()].map((entry) => entry.path);
  assert.equal(parentReadPaths.includes(join(root, "src", "b", "target.ts")), false);
  const evidenceRecords = internalParent.subagentEvidenceIndex.list(root);
  assert.ok(
    evidenceRecords.some(
      (record) => record.file_path === join(root, "src", "b", "target.ts") && record.modified,
    ),
  );
});

test("live delegation policy switches across turns and tester file limits survive fork", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-tester-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const profiles = [
    { name: "tester", source: "built-in" as const, systemPrompt: "Verify", description: "QA" },
  ];
  let autoRoleDelegation = true;
  const events: SessionEvent[] = [];
  const requests: ModelRequest[] = [];
  let step = 0;
  const runtime = new AgentRuntime(
    createSessionId("tester-parent"),
    {
      workingDirectory: root,
      workspacePath: root,
      mode: "yolo",
      modelStreaming: "off",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      titleGeneration: { enabled: false },
      modelSelection: { providerId: "test", modelId: "test-model" },
      subagents: {
        enabled: true,
        profiles,
        outputRootDir: join(root, ".agents-out"),
        readLiveRoleRoster: async () => ({ profiles, autoRoleDelegation, teamRestricted: true }),
      },
    },
    {
      fileSystemPort: createLocalTestFileSystemPort(),
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: ({ selection }) =>
        createScriptedModel(selection, async (request) => {
          requests.push(request);
          step += 1;
          if (step === 1 || step === 5) {
            return {
              text: "",
              toolCalls: [
                {
                  id: "delegate-" + step,
                  name: "Agent",
                  input: {
                    subagent_type: "tester",
                    prompt: "Verify only",
                    description: "Verify",
                    fork_context: step === 5,
                  },
                },
              ],
            };
          }
          if (step === 2 || step === 6) {
            return {
              text: "",
              toolCalls: [
                {
                  id: "write-" + step,
                  name: "Write",
                  input: {
                    file_path: join(root, "unauthorized-" + step + ".test.ts"),
                    content: "forbidden",
                  },
                },
              ],
            };
          }
          return { text: "Done." };
        }),
    },
  );
  await runtime.executeTurn("Use tester to verify.");
  assert.doesNotMatch(JSON.stringify(requests[0]?.tools), /tester: QA/u);
  assert.throws(() => runtime.getSubagentProfiles("backend"), /unavailable/u);
  assert.ok(runtime.getSubagentProfiles("tester").some((role) => role.name === "tester"));
  autoRoleDelegation = false;
  await runtime.executeTurn("@tester Verify again.");
  autoRoleDelegation = true;
  await runtime.executeTurn("Report.");
  assert.equal(requests.length, 9);
  assert.equal(
    requests[1]?.tools?.some((tool) => tool.name === "Write"),
    false,
  );
  assert.ok(
    requests[5]?.tools?.some((tool) => tool.name === "Write"),
    "fork retains parent schemas",
  );
  for (const n of [2, 6]) {
    await assert.rejects(stat(join(root, "unauthorized-" + n + ".test.ts")), { code: "ENOENT" });
  }
  const policies = requests[8]!.messages
    .map((message) => modelMessageContentToText(message.content))
    .flatMap((text) => text.match(/auto-delegation enabled|manual mode/gu) ?? []);
  assert.deepEqual(policies, ["auto-delegation enabled", "manual mode", "auto-delegation enabled"]);
});

for (const scenario of ["throttled", "fixed", "timeout", "disabled", "first turn"] as const)
  test("fork and model plan selection: " + scenario, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-fork-fallback-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const usePlan = scenario !== "fixed" && scenario !== "first turn";
    const seenModels: string[] = [];
    const storedEvents: SessionEvent[] = [];
    let parentCalled = false;

    const runtime = new AgentRuntime(
      createSessionId("fork-fallback-parent"),
      {
        workingDirectory: root,
        workspacePath: root,
        mode: "yolo",
        modelStreaming: "off",
        compact: { enabled: false },
        memory: { enabled: false },
        mcp: { enabled: false },
        titleGeneration: { enabled: false },
        modelSelection: { providerId: "deepseek", modelId: "deepseek-reasoner" },
        subagents: {
          enabled: true,
          outputRootDir: join(root, ".agents-out"),
          modelPlanPolicy: {
            inherit: {},
            plan: {
              name: "test",
              id: "1",
              preference: "balanced",
              fast: { providerId: "p", modelId: "fast" },
              balanced: { providerId: "p", modelId: "balanced" },
              deep: { providerId: "p", modelId: "deep" },
              fallback:
                scenario === "disabled" ? undefined : { providerId: "backup", modelId: "safe" },
            },
          },
          builtInModelSelectionOverrides: usePlan
            ? {}
            : {
                Explore: { providerId: "deepseek", modelId: "deepseek-chat" },
              },
        },
      },
      {
        fileSystemPort: createLocalTestFileSystemPort(),
        eventStore: {
          append: async (event: SessionEvent) => {
            const stored = { ...event, sequenceNumber: storedEvents.length + 1 };
            storedEvents.push(stored);
            return stored;
          },
          getEvents: async () => storedEvents,
        } as never,
        modelFactory: ({ selection }) =>
          createScriptedModel(selection, async () => {
            seenModels.push(`${selection.providerId}/${selection.modelId}`);
            if (scenario !== "first turn" && seenModels.length === 1) return { text: "Ready" };
            if (scenario === "timeout" && selection.modelId === "deep")
              throw Object.assign(new Error("Timeout"), { reason: "timeout" });
            if (selection.modelId === "deep")
              throw Object.assign(new Error("Rate limited"), {
                statusCode: 429,
                reason: "rate_limited",
              });
            if (!parentCalled) {
              parentCalled = true;
              return {
                text: "",
                toolCalls: [
                  {
                    id: "turn1-fork-attempt",
                    name: "Agent",
                    input: {
                      subagent_type: "Explore",
                      complexity: "high",
                      fork_context: true,
                      description: "First turn explore",
                      prompt: "Check directory",
                    },
                  },
                ],
              };
            }
            return { text: "Done." };
          }),
      },
    );

    if (scenario !== "first turn") await runtime.executeTurn("Prepare");
    const result = await runtime.executeTurn("Run explore now.");
    assert.equal(result.response, "Done.");
    assert.deepEqual(seenModels, [
      "deepseek/deepseek-reasoner",
      ...(scenario === "first turn" ? [] : ["deepseek/deepseek-reasoner"]),
      usePlan ? "p/deep" : "deepseek/deepseek-chat",
      ...(scenario === "throttled" ? ["backup/safe"] : []),
      "deepseek/deepseek-reasoner",
    ]);
  });
