import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { getDefaultConfigPath } from "@lcode/adapters/config";
import {
  lcodeLspConnectionsChangedSchema,
  lcodeProtocolNotifications,
  PROJECT_NATIVE_METHOD,
  type LCodeLspConnectionsChanged,
} from "@lcode/shared";
import { createAppAdapters, type AppAdapters } from "../app/app-adapters.js";
import { createLspLifecycleLogger } from "../app/lsp-logging.js";
import type { LCodeApp } from "../app/types.js";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { BoundedValueMap } from "../lcode-protocol-v4/conversation-telemetry-state.js";
import { normalizeToolFact } from "../lcode-protocol-v4/conversation-telemetry-tool-facts.js";
import { LCodeProtocolAgentServer } from "./server.js";
import { createLspConnectionObserver } from "./lsp-connections.js";
import { ProjectNativeServer } from "./project-native-server.js";

test("invalid metadata cannot suppress other instances or their final empty snapshot", () => {
  const entries: unknown[] = [];
  const register = createLspConnectionObserver({ notify: ({ params }) => entries.push(params) });
  const local = { root: process.cwd(), serverId: "ts" };
  const release = register(local);
  const invalid = register({ ...local, remoteSessionId: "x".repeat(513) });
  release();
  release();
  assert.deepEqual(entries, [
    { sequence: 1, connections: [local] },
    { sequence: 2, connections: [] },
  ]);
  invalid();
  assert.equal(entries.length, 2);
});

// Hold hover until the owner retires. No response or timer can stand in for the handshake.
const fixture = String.raw`
let pending = Buffer.alloc(0);
process.stdin.on("data", chunk => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const offset = pending.indexOf("\r\n\r\n");
    if (offset < 0) return;
    const end = offset + 4 + Number(pending.subarray(0, offset).toString().split(":")[1]);
    if (pending.length < end) return;
    const {method,id} = JSON.parse(pending.subarray(offset + 4, end));
    pending = pending.subarray(end);
    if (method === "exit") process.exit(0);
    if (method !== "initialize" && method !== "shutdown") continue;
    const result = method === "shutdown" ? null : {capabilities:{textDocumentSync:2,hoverProvider:true}};
    const body = JSON.stringify({jsonrpc:"2.0", id, result});
    process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  }
});`;

test(
  "stdio snapshots retain identical app and project-native connections until their individual owners retire",
  { timeout: 15000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "lcode-lsp-owners-")));
    const env = { LCODE_DATA_BASE_DIR: root };
    const configPath = getDefaultConfigPath(env);
    const entry = join(root, "fixture.cjs");
    const lsp = {
      enabled: true,
      trustedRoots: [root],
      servers: [
        { id: "ts", command: process.execPath, args: [entry], extensions: { ".ts": "typescript" } },
      ],
    };
    let app!: AppAdapters;
    const server = new LCodeProtocolAgentServer({
      env,
      async createLCodeApp(options) {
        assert.ok(options?.onLspConnection);
        app = await createAppAdapters(
          {
            workingDirectory: root,
            options: {
              ...options,
              env,
              httpClientPort: {},
              executionPort: {},
              fileSystemPort: {},
              artifactStore: {},
              inputHistoryStore: {},
            },
            configResult: {
              config: { permission: { allowedTools: [], disallowedTools: [] } },
              sources: { user: { loaded: true } },
            },
            logger: { debug() {}, warn() {} },
            startupTimer: { mark() {} },
          } as never,
          {
            storageRoot: root,
            cliStorageRoot: root,
            configuredMcpServers: {},
            runtimeConfig: { mcp: { enabled: false } },
          } as never,
        );
        return {
          runtime: { beginShutdown() {} },
          refreshLsp: () => app.lspPort?.refresh?.() ?? Promise.resolve(),
          close: app.closeOwnedLsp,
        } as unknown as LCodeApp;
      },
    });
    t.after(async () => {
      await server.shutdown();
      server.disposeProjections();
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(dirname(configPath), { recursive: true });
    await writeFile(entry, fixture);
    await writeFile(join(root, "file.ts"), "sample");
    await writeFile(configPath, JSON.stringify({ lsp }));
    const snapshots: LCodeLspConnectionsChanged[] = [];
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    server.setNotificationSink((message) => {
      if (
        !("method" in message) ||
        message.method !== lcodeProtocolNotifications.lspConnectionsChanged
      )
        return;
      snapshots.push(lcodeLspConnectionsChangedSchema.parse(message.params));
      if (snapshots.length === 1) first.resolve();
      if (snapshots.length === 2) second.resolve();
    });
    const identity = { workspaceIdentity: "target", remoteSessionId: "remote" };
    const query = {
      operation: "hover",
      filePath: "file.ts",
      position: { line: 0, character: 0 },
    } as const;
    const native = (method: "capabilities" | "query" | "close") =>
      server.handleMessage({
        id: method,
        method: PROJECT_NATIVE_METHOD,
        params: {
          workspace: { workspacePath: root, workspaceKey: identity.workspaceIdentity, ...identity },
          request: {
            ownerId: "owner",
            callId: method,
            routeToken: "verified",
            operation: {
              port: method === "close" ? "execution" : "lsp",
              method,
              args: method === "query" ? [query] : [],
            },
          },
        },
      });
    await server["context"].deps.createLCodeApp();
    const port = app.lspPort;
    assert.ok(port?.refresh);
    assert.ok(port.availableFor?.(root));
    const capabilities = await native("capabilities");
    assert.ok(capabilities && "result" in capabilities);
    assert.deepEqual(capabilities.result, {
      version: 1,
      extensions: [".ts"],
      supportsBatch: true,
    });
    assert.equal(snapshots.length, 0);
    const pending = assert.rejects(port.query({ ...query, workspaceRoot: root, ...identity }), {
      code: "unavailable",
    });
    await first.promise;
    const project = native("query");
    await second.promise;
    await writeFile(configPath, JSON.stringify({ lsp, lspReloadToken: "next" }));
    // process/lspConfigChanged 通知应立刻触发所有活跃 app 与 project-native owner 的刷新与回收。
    await server.handleMessage({
      method: lcodeProtocolNotifications.lspConfigChanged,
      params: {},
    });
    await pending;
    await project;
    await native("close");
    await server.shutdown();
    const connection = { root, serverId: "ts", ...identity };
    assert.equal(snapshots[0]?.connections.length, 1);
    assert.deepEqual(snapshots[0]?.connections[0], connection);
    assert.equal(snapshots[1]?.connections.length, 2);
    assert.deepEqual(snapshots.at(-1)?.connections, []);
  },
);

test("createLspLifecycleLogger and V4 telemetry normalizer preserve structured LSP and BashBatch facts", () => {
  const logs: Array<{ level: string; msg: string; ctx: Record<string, unknown> }> = [];
  const onLifecycle = createLspLifecycleLogger({
    debug() {},
    info(msg: string, ctx?: Record<string, unknown>) {
      logs.push({ level: "info", msg, ctx: ctx ?? {} });
    },
    warn(msg: string, ctx?: Record<string, unknown>) {
      logs.push({ level: "warn", msg, ctx: ctx ?? {} });
    },
    error() {},
  } as never);
  assert.ok(onLifecycle);
  onLifecycle({ type: "started", serverId: "typescript", initDurationMs: 420, reuse: true });
  onLifecycle({ type: "evicted", serverId: "typescript", reason: "idle" });
  onLifecycle({
    type: "stderr",
    serverId: "typescript",
    code: "server_exited",
    stderr: "fatal at /opt/private/repo/app.ts and file:///C:/Users/secret/a.ts --flag=1",
  });
  assert.deepEqual(
    logs.map((l) => [l.level, l.ctx.event, l.ctx.serverId]),
    [
      ["info", "lsp.server.started", "typescript"],
      ["info", "lsp.server.evicted", "typescript"],
      ["warn", "lsp.server.stderr", "typescript"],
    ],
  );
  const stderrLog = String(logs[2]?.ctx.stderr ?? "");
  assert.doesNotMatch(stderrLog, /private|secret|file:\/\//u);
  assert.match(stderrLog, /\[path redacted\]/);
  assert.match(stderrLog, /--flag=1/);

  const state = { toolNameByCall: new BoundedValueMap<string>() };
  const baseContext = {
    sessionId: "sess_test",
    turnId: "turn_1",
    turnKey: "turn_1",
    sourceCommandId: undefined,
    base: {
      version: 1 as const,
      eventId: "ev_1",
      eventSeq: 1,
      occurredAt: 1_765_670_400_000,
      sessionId: "sess_test",
      turnId: "turn_1",
    },
  };
  const lspFact = normalizeToolFact(state, baseContext, {
    type: SessionEventType.ToolCallResult,
    payload: {
      toolCallId: "call_lsp",
      toolName: "LSP",
      duration: 120,
      result: {
        success: true,
        content: "{}",
        perf: {
          totalMs: 125,
          backend: "lsp",
          detail: {
            kind: "lsp",
            lsp: {
              operation: "findReferences",
              queryCount: 2,
              serverId: "typescript",
              reused: true,
              status: "ok",
              batchMode: "shared-open",
            },
          },
        },
      },
    },
  } as unknown as SessionEvent);
  assert.ok(lspFact && lspFact.kind === "tool.lifecycle");
  assert.equal(lspFact.performance?.toolBackend, "lsp");
  assert.equal(lspFact.performance?.lspServerId, "typescript");
  assert.equal(lspFact.performance?.lspBatchMode, "shared-open");

  const batchFact = normalizeToolFact(state, baseContext, {
    type: SessionEventType.ToolCallResult,
    payload: {
      toolCallId: "call_batch",
      toolName: "BashBatch",
      duration: 80,
      result: {
        success: true,
        content: "ok",
        perf: {
          totalMs: 82,
          backend: "execd-native",
          detail: {
            kind: "batch",
            batch: {
              jobCount: 3,
              builtinCount: 2,
              externalCount: 1,
              nodeCount: 0,
              skippedCount: 0,
              failedCount: 0,
            },
          },
        },
      },
    },
  } as unknown as SessionEvent);
  assert.ok(batchFact && batchFact.kind === "tool.lifecycle");
  assert.equal(batchFact.performance?.toolBackend, "execd-native");
  assert.equal(batchFact.performance?.batchBuiltinCount, 2);
  assert.equal(batchFact.performance?.batchExternalCount, 1);
});

test("ProjectNativeServer.refreshLsp awaits in-flight owner.lsp initialization", async () => {
  const gate = Promise.withResolvers<void>();
  let refreshes = 0;
  const nativeServer = new ProjectNativeServer(undefined, async () => {
    await gate.promise;
    return {
      extensionsFor: () => [".ts"],
      invalidate() {},
      async refresh() {
        refreshes++;
      },
      async close() {},
      async query() {
        throw new Error("unused");
      },
    };
  });
  try {
    const capCall = nativeServer.call({
      workspace: { workspacePath: process.cwd(), workspaceKey: process.cwd() },
      request: {
        ownerId: "inflight-owner",
        callId: "cap-1",
        routeToken: "verified",
        operation: { port: "lsp", method: "capabilities", args: [] },
      },
    });
    const refreshCall = nativeServer.refreshLsp();
    gate.resolve();
    await Promise.all([capCall, refreshCall]);
    // capabilities 本身触发一次 refresh，并发等待在途 owner.lsp 的 refreshLsp 再触发一次。
    assert.equal(refreshes, 2, "in-flight owner.lsp must still receive refreshLsp");
    await nativeServer.refreshLsp();
    assert.equal(refreshes, 3, "settled owner.manager must receive subsequent refreshLsp");
  } finally {
    await nativeServer.close();
  }
});
