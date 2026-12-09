import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveExecutionCommand } from "@lcode/adapters/exec";
import { createRootTraceContext } from "@lcode/contracts";
import type { LCodeApp } from "../app/types.js";
import { browserFixture } from "./browser-control-broker.fixture.js";
import { activateSessionForResume, registerForkedSession } from "./server-operations.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { ProtocolRuntimeResources } from "./runtime-resources.js";
import type { AgentRuntimeConfig } from "@lcode/core";
import { createSessionRecordForV4 } from "./server-operations.js";
import { createV4SessionHost } from "./v4-bridge-session-host.js";
import { V4CommandExecutor } from "../lcode-protocol-v4/commands/executor.js";
import type { V4CommandCoreHost } from "../lcode-protocol-v4/commands/types.js";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { projectContextForDefinition, type ProjectContextSnapshot } from "@lcode/shared";

function fixture() {
  const { context } = browserFixture();
  let fail = true;
  let created = 0,
    resumed = 0,
    closed = 0,
    unsubscribed = 0;
  let wait: Promise<void> | undefined;
  let subscriptionFailure = false;
  const runtimeConfigs: AgentRuntimeConfig[] = [];
  const restoredScopes: Array<ProjectContextSnapshot | undefined> = [];
  context.appRuntimePreferences = {} as LCodeProtocolAgentServerContext["appRuntimePreferences"];
  context.v4Interactions = {
    initializeAskUserQuestionAutoResolutionEnabled: async () => {},
  } as unknown as LCodeProtocolAgentServerContext["v4Interactions"];
  const original = context.requestClient;
  context.requestClient = (method, params, schema, options) =>
    (params as { scope: string }).scope === "runtime-materialization"
      ? Promise.resolve(
          schema.parse({ memoryEnabled: false, nativeSearchEnhancementsEnabled: true }),
        )
      : original(method, params, schema, options);
  context.deps = {
    cwd: "fixture",
    sessionStore: {
      getSession: async (id: string) => ({
        id,
        path: "fixture",
        directory: "fixture",
        workspaceID: "fixture",
        taskType: "interactive",
        time: { created: 1, updated: 2 },
      }),
      messages: async () => [],
    },
    createSessionEventStore: () => ({ deleteSession: async () => {} }),
    createLCodeApp: async (options: {
      sessionId: string;
      runtimeConfig: AgentRuntimeConfig;
      resumeProjectContext?: ProjectContextSnapshot;
    }) => {
      created++;
      runtimeConfigs.push(options.runtimeConfig);
      restoredScopes.push(options.resumeProjectContext);
      return {
        sessionId: options.sessionId,
        getMode: () => "build",
        runtime: {
          subscribeEvents: () => {
            if (subscriptionFailure) throw new Error("fixture subscription failure");
            return () => {
              unsubscribed++;
            };
          },
        },
        resume: async () => {
          resumed++;
          await wait;
          if (fail) throw new Error("fixture resume failure");
          return {};
        },
        close: async () => {
          closed++;
        },
      };
    },
  } as unknown as LCodeProtocolAgentServerContext["deps"];
  return {
    context,
    runtimeConfigs,
    restoredScopes,
    failSubscription: () => {
      subscriptionFailure = true;
    },
    succeed: () => {
      fail = false;
    },
    waitFor: (promise: Promise<void>) => {
      wait = promise;
    },
    counts: () => ({ created, resumed, closed, unsubscribed }),
  };
}

test("new protocol records default to grouped without a Desktop setting", async () => {
  const f = fixture();
  await createSessionRecordForV4(f.context, {
    workspace: { workspacePath: "fixture", workspaceKey: "fixture" },
  });
  assert.equal(f.runtimeConfigs[0]?.capabilityExposure, "grouped");
  assert.equal(f.runtimeConfigs.length, 1);
});

test("Agent ignores user-configured integratedTerminalShell and always adopts native host shell selection", async () => {
  const { context } = fixture();
  let userExecutionShellPrefCalls = 0;
  const requestClient = context.requestClient;
  context.requestClient = (method, params, schema, options) => {
    if (
      method === "session/requestRuntimePreferences" &&
      (params as { scope: string }).scope === "user-execution"
    ) {
      userExecutionShellPrefCalls += 1;
      return Promise.resolve(
        schema.parse({
          nativeSearchEnhancementsEnabled: false,
          integratedTerminalShell: {
            mode: "shell",
            dialect: "powershell",
            id: "pwsh",
            label: "PowerShell 7",
            path: join(tmpdir(), randomUUID(), "pwsh.exe"),
          },
        }),
      );
    }
    return requestClient(method, params, schema, options);
  };
  const createApp = context.deps.createLCodeApp;
  context.deps.createLCodeApp = async (options) => {
    const selection = await options?.resolveBashShellSelection?.(createRootTraceContext());
    assert.notEqual(selection?.source, "user-config");
    assert.notEqual(selection?.dialect, "powershell");
    assert.equal(userExecutionShellPrefCalls, 0);
    assert.doesNotThrow(() =>
      resolveExecutionCommand({
        mode: "shell",
        command: "echo ok",
        shellProfile: "posix-bash",
        shellOverride: selection,
      }),
    );
    return createApp(options);
  };
  await createSessionRecordForV4(context, {
    workspace: { workspacePath: "fixture", workspaceKey: "fixture" },
  });
});

test("cold resume defaults to grouped and accepts explicit internal full/shadow overrides", async () => {
  for (const mode of [undefined, "full", "shadow", "grouped"] as const) {
    const f = fixture();
    f.succeed();
    await activateSessionForResume(f.context, {
      sessionId: "recover",
      ...(mode ? { capabilityExposure: mode } : {}),
    });
    assert.equal(f.runtimeConfigs[0]?.capabilityExposure, mode ?? "grouped");
  }
});

for (const entry of ["cold restore", "fork registration"] as const)
  test(`${entry}: workset scope is applied before app construction while retaining persisted identity`, async () => {
    const f = fixture();
    f.succeed();
    const parent =
      entry === "fork registration"
        ? (await activateSessionForResume(f.context, { sessionId: "source" })).record
        : undefined;
    const reference = {
      executionSetId: "a".repeat(32),
      projectId: "p",
      origin: { workspacePath: "fixture" },
      bindings: [
        { repositoryId: "b".repeat(32), bindingId: "c".repeat(32), workspacePath: "fixture" },
        { repositoryId: "d".repeat(32), bindingId: "e".repeat(32), workspacePath: "/remaining" },
      ],
    };
    const scope = {
      ...projectContextForDefinition(
        {
          id: "p",
          name: "Project",
          primaryFolderPath: "/remaining",
          sourceFolderPaths: ["/remaining"],
        },
        reference.origin,
      ),
      executionSetId: reference.executionSetId,
    };
    f.context.deps.sessionStore!.sessionEntries = async () =>
      [
        {
          type: "runtime/worktree_binding",
          data: {
            workspacePath: "fixture",
            workspaceKey: "fixture",
            workspaceIdentity: "fixture",
            executionSetRef: reference,
          },
        },
      ] as never;
    const original = f.context.requestClient;
    f.context.requestClient = (method, params, schema, options) =>
      method === "executionSet/prepareExecution"
        ? Promise.resolve(schema.parse({ reference, context: scope }))
        : method === "session/requestRuntimePreferences" &&
            (params as { scope?: string }).scope === "project-admission"
          ? Promise.resolve(
              schema.parse({ projectContext: scope, nativeSearchEnhancementsEnabled: true }),
            )
          : original(method, params, schema, options);
    if (parent) {
      await registerForkedSession(
        f.context,
        parent,
        {
          forkedSessionId: "recover",
          parentSessionId: "source",
        } as Parameters<typeof registerForkedSession>[2],
        {
          runtimeConfig: { mode: "build", model: "" },
          inheritLatestTarget: false,
          includeSnapshot: false,
        },
      );
    } else {
      await activateSessionForResume(f.context, { sessionId: "recover" });
    }
    assert.equal(f.runtimeConfigs.at(-1)!.workingDirectory, "/remaining");
    assert.equal(f.runtimeConfigs.at(-1)!.workspacePath, "fixture");
    assert.equal(f.runtimeConfigs.at(-1)!.workspaceIdentity, "fixture");
    assert.deepEqual(f.restoredScopes.at(-1), scope);
  });

test("V4 command, handler and session host preserve the internal strategy through real materialization", async () => {
  for (const mode of [undefined, "full", "shadow", "grouped"] as const) {
    const f = fixture();
    const host = {
      ...createV4SessionHost(f.context, async () => {}),
      getRecord: (id: string) => f.context.sessions.get(id),
    } as unknown as V4CommandCoreHost;
    await new V4CommandExecutor(host).execute({
      commandId: "create-capability",
      clientId: "fixture",
      sessionId: null,
      type: "createSession",
      payload: { workspaceId: "/fixture", ...(mode ? { capabilityExposure: mode } : {}) },
    } as CommandEnvelope);
    assert.equal(f.runtimeConfigs[0]?.capabilityExposure, mode ?? "grouped");
  }
});

test("resuming an active record never hot-switches its capability strategy or cancellation owner", async () => {
  for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
    const f = fixture();
    f.succeed();
    const first = await activateSessionForResume(f.context, { sessionId: "recover" });
    const abort = new AbortController();
    first.record.activeAbortController = abort;
    first.record.deliveryKind = deliveryKind;
    const again = await activateSessionForResume(f.context, {
      sessionId: "recover",
      capabilityExposure: "full",
    });
    assert.equal(again.record, first.record);
    assert.equal(f.runtimeConfigs.length, 1);
    assert.equal(f.runtimeConfigs[0]?.capabilityExposure, "grouped");
    assert.equal(abort.signal.aborted, false);
  }
});

test("failed root resume rolls back its candidate and the next resume actually retries", async () => {
  const f = fixture();
  await assert.rejects(
    activateSessionForResume(f.context, { sessionId: "recover" }),
    /fixture resume failure/,
  );
  assert.equal(f.context.sessions.has("recover"), false);
  assert.deepEqual(f.counts(), { created: 1, resumed: 1, closed: 1, unsubscribed: 1 });
  f.succeed();
  await activateSessionForResume(f.context, { sessionId: "recover" });
  assert.equal(f.context.sessions.has("recover"), true);
  assert.equal(f.counts().resumed, 2);
});

test("concurrent resume has one candidate and does not publish before initialization", async () => {
  const f = fixture();
  f.succeed();
  let release!: () => void;
  f.waitFor(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  const first = activateSessionForResume(f.context, { sessionId: "recover" });
  const second = activateSessionForResume(f.context, { sessionId: "recover" });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(f.context.sessions.has("recover"), false);
    assert.equal(f.counts().created, 1);
  } finally {
    release();
    await Promise.all([first, second]);
  }
});

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const)
  test(`MC-03 ${deliveryKind}: resume with changed MCP preserves the active record and cancellation owner`, async () => {
    const f = fixture();
    f.succeed();
    const oldServers = [{ name: "fixture", command: "node", args: ["old.mjs"], env: [] }];
    const { record } = await activateSessionForResume(f.context, {
      sessionId: "recover",
      mcpServers: oldServers,
    });
    const active = new AbortController();
    record.activeAbortController = active;
    record.deliveryKind = deliveryKind;
    // 配置页保存的新 MCP 只能影响后续物化；重复打开/恢复活动会话不能替换其运行实例。
    const resumed = await activateSessionForResume(f.context, {
      sessionId: "recover",
      mcpServers: [{ name: "fixture", command: "node", args: ["new.mjs"], env: [] }],
    });
    assert.equal(resumed.record, record);
    assert.equal(record.activeAbortController, active);
    assert.equal(active.signal.aborted, false);
    assert.equal(record.deliveryKind, deliveryKind);
    assert.deepEqual(record.executionMcpServers, oldServers);
    assert.deepEqual(f.counts(), { created: 1, resumed: 1, closed: 0, unsubscribed: 0 });
  });

test("failed app close remains owned and is retried before a new same-ID app allocation", async () => {
  let attempts = 0,
    created = 0;
  const resources = new ProtocolRuntimeResources(async () => {
    created++;
    return {
      sessionId: "recover",
      runtime: { beginShutdown() {} },
      close: async () => {
        attempts++;
        if (attempts === 1) throw new Error("fixture close failure");
      },
    } as unknown as LCodeApp;
  });
  const app = await resources.create({ sessionId: "recover" } as never);
  await assert.rejects(app.close!(), /fixture close failure/);
  await resources.create({ sessionId: "recover" } as never);
  assert.equal(attempts, 2);
  assert.equal(created, 2);
  await resources.close();
});

test("record subscription failure closes the app created before record publication", async () => {
  const f = fixture();
  f.failSubscription();
  await assert.rejects(
    activateSessionForResume(f.context, { sessionId: "recover" }),
    /fixture subscription failure/,
  );
  assert.equal(f.context.sessions.has("recover"), false);
  assert.equal(f.counts().closed, 1);
});
