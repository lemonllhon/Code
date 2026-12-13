import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  DynamicWorkflowRunAmendRequest,
  DynamicWorkflowRunPort,
  DynamicWorkflowRunSubmitRequest,
  ModelCatalogPort,
} from "@lcode/contracts";
import { resolveCreateWorkflowInput } from "../../tool/handlers/create-workflow-source.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { amendWorkflowRunSettings } from "./dynamic-workflow-run-settings.js";
import { startSavedWorkflowRun } from "./dynamic-workflow-run-start.js";

test("GUI settings revision inherits predecessor actor model overrides", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "lcode-workflow-settings-"));
  const script = 'const writer = agent("writer");\nreturn await writer.ask("Draft it");';
  const actorModelOverrides = [
    {
      name: "writer",
      selection: {
        providerId: "provider-b",
        modelId: "model-b",
        options: { reasoningLevel: "high", speed: "fast" },
      },
    },
  ] as const;
  let submitted: DynamicWorkflowRunAmendRequest | undefined;
  const port = {
    concurrencyCeiling: () => 4,
    getTask: async () => ({
      runId: "run-1",
      taskId: "run-1",
      startedAt: new Date(0),
      status: "running",
      runStatus: "running",
      parentSessionId: "session-1",
      maxConcurrency: 2,
      actorModelOverrides,
    }),
    getScript: async () => script,
    amend: async (request: DynamicWorkflowRunAmendRequest) => {
      submitted = request;
      return { ok: true as const, runId: "run-2", supersededRunId: "run-1" };
    },
  } as DynamicWorkflowRunPort;
  const runtime = {
    branchGeneration: 0,
    dynamicWorkflowRunPort: port,
    enqueueRuntimeCommand: () => undefined,
    executor: { trackExternalBackgroundTask: async () => undefined },
    rootTraceContext: { traceId: "trace-1" },
    sessionId: "session-1",
    workingDirectory: cwd,
  } as unknown as AgentRuntimeInternal;

  try {
    const result = await amendWorkflowRunSettings.call(runtime, {
      runId: "run-1",
      maxConcurrency: 1,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(submitted?.actorModelOverrides, actorModelOverrides);
  } finally {
    assert.ok(cwd.startsWith(join(tmpdir(), "lcode-workflow-settings-")));
    await rm(cwd, { recursive: true, force: true });
  }
});

test("GUI settings revision clears actorModelOverrides when actorModelOverrides is null", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "lcode-workflow-settings-clear-"));
  const script = 'const writer = agent("writer");\nreturn await writer.ask("Draft it");';
  let submitted: DynamicWorkflowRunAmendRequest | undefined;
  const port = {
    concurrencyCeiling: () => 4,
    getTask: async () => ({
      runId: "run-1",
      taskId: "run-1",
      startedAt: new Date(0),
      status: "running",
      runStatus: "running",
      parentSessionId: "session-1",
      actorModelOverrides: [
        { name: "writer", selection: { providerId: "provider-b", modelId: "model-b" } },
      ],
    }),
    getScript: async () => script,
    amend: async (request: DynamicWorkflowRunAmendRequest) => {
      submitted = request;
      return { ok: true as const, runId: "run-2", supersededRunId: "run-1" };
    },
  } as DynamicWorkflowRunPort;
  const runtime = {
    branchGeneration: 0,
    dynamicWorkflowRunPort: port,
    enqueueRuntimeCommand: () => undefined,
    executor: { trackExternalBackgroundTask: async () => undefined },
    rootTraceContext: { traceId: "trace-1" },
    sessionId: "session-1",
    workingDirectory: cwd,
  } as unknown as AgentRuntimeInternal;

  try {
    const result = await amendWorkflowRunSettings.call(runtime, {
      runId: "run-1",
      actorModelOverrides: null,
    });
    assert.equal(result.ok, true);
    assert.equal(submitted?.actorModelOverrides, undefined);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("resolveCreateWorkflowInput and startSavedWorkflowRun precheck static persona.model and subagentSelection", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "lcode-workflow-precheck-"));
  const catalog: ModelCatalogPort = {
    listModels: () => [
      {
        providerId: "openai",
        modelId: "gpt-5.4",
        current: true,
        reasoningLevels: ["low", "high"],
        speeds: ["standard", "fast"],
        defaultSpeed: "standard",
      },
    ],
  };

  try {
    const badStaticScript = `
const rev = agent("rev", { model: { providerId: "missing", modelId: "nope" } });
return await rev.ask("check");
`;
    const precheck = await resolveCreateWorkflowInput(
      { script: badStaticScript },
      cwd,
      4,
      catalog,
    );
    assert.equal(precheck.result, false);
    if (!precheck.result) {
      assert.match(precheck.message, /unavailable persona\.model 'missing\/nope'/);
    }

    await mkdir(join(cwd, ".lcode", "workflows"), { recursive: true });
    await writeFile(
      join(cwd, ".lcode", "workflows", "quick-check.dwf.ts"),
      '/* lcode-workflow\ndescription: test\n*/\nconst w = agent("w");\nreturn await w.ask("hi");\n',
      "utf8",
    );

    let submittedRequest: DynamicWorkflowRunSubmitRequest | undefined;
    const runtime = {
      branchGeneration: 0,
      modelCatalogPort: catalog,
      hasActiveOrQueuedTurnWork: () => false,
      ensureContextInitialized: async () => undefined,
      ensureSessionPersisted: async () => undefined,
      emitEvent: async () => undefined,
      sessionStore: { createMessage: async () => undefined, createPart: async () => undefined },
      executor: { trackExternalBackgroundTask: async () => undefined },
      dynamicWorkflowRunPort: {
        submit: async (req: DynamicWorkflowRunSubmitRequest) => {
          submittedRequest = req;
          return { runId: "run-saved-1" };
        },
      } as unknown as DynamicWorkflowRunPort,
      rootTraceContext: { traceId: "trace-saved" },
      sessionId: "session-saved",
      workingDirectory: cwd,
    } as unknown as AgentRuntimeInternal;

    const unavailableResult = await startSavedWorkflowRun.call(runtime, {
      name: "quick-check",
      scope: "project",
      subagentSelection: { providerId: "missing", modelId: "nope" },
    });
    assert.deepEqual(
      { ok: unavailableResult.ok, reason: !unavailableResult.ok ? unavailableResult.reason : "" },
      { ok: false, reason: "model_unavailable" },
    );

    const validResult = await startSavedWorkflowRun.call(runtime, {
      name: "quick-check",
      scope: "project",
      subagentSelection: {
        providerId: "openai",
        modelId: "gpt-5.4",
        options: { reasoningLevel: "high", speed: "fast" },
      },
    });
    assert.equal(validResult.ok, true);
    assert.deepEqual(submittedRequest?.subagentModel, {
      providerId: "openai",
      modelId: "gpt-5.4",
      options: { reasoningLevel: "high", speed: "fast" },
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
