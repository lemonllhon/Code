import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import {
  ChannelClient,
  ChannelServer,
  Emitter,
  Event,
  ProxyChannel,
  SocketProtocol,
} from "@lcode/rpc";
import { PROVIDER_ACCOUNT_RELAY_CHANNEL, PROVIDER_ACCOUNT_RELAY_ENV } from "@lcode/shared";
import type { ProviderAccountRelayService } from "@lcode/services";
import {
  createProjectPromptSettingsRelay,
  PROJECT_PROMPT_SETTINGS_CHANNEL,
  type ProjectPromptSettingsRelay,
} from "@lcode/services/node";
import {
  buildRemoteWorkspaceIdentity,
  type AppSettings,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import type { IRemoteBackend } from "./backend.js";
import { connectRemote } from "./connect.js";
import { wrapStdioStream } from "./stdio-socket.js";

function fixture(t: test.TestContext, supportsRelay = true, supportsContinuation = false) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const close = new Emitter<number>();
  let peerClient: ChannelClient | undefined;
  let peerServer: ChannelServer | undefined;
  let protocol: SocketProtocol | undefined;
  let disposed = 0;
  let relayDisposed = 0;
  const commands: string[] = [];
  const relay = {
    service: {
      onDidChange: Event.None,
      getView: async () => ({
        revision: 4,
        channels: [],
        accounts: [{ connectionId: "fixture-account", channelId: "codex", models: [] }],
      }),
    } as unknown as ProviderAccountRelayService,
    dispose() {
      relayDisposed++;
    },
  };
  const backend: IRemoteBackend = {
    detect: async () => ({ platform: "linux", arch: "x64" }),
    exec: async (command) => {
      commands.push(command);
      stdin.once("data", () => {
        setImmediate(() => {
          if (disposed) return;
          protocol = new SocketProtocol(
            wrapStdioStream({ stdin: stdout, stdout: stdin, stderr, onClose: close.event }),
          );
          // 与生产 stdio 同序：反向 client 先监听，再发正向 Initialize。
          peerClient = new ChannelClient(protocol);
          const source = ProxyChannel.toService<ProviderAccountRelayService>(
            peerClient.getChannel(PROVIDER_ACCOUNT_RELAY_CHANNEL),
          );
          const settings = ProxyChannel.toService<ProjectPromptSettingsRelay>(
            peerClient.getChannel(PROJECT_PROMPT_SETTINGS_CHANNEL),
          );
          peerServer = new ChannelServer(protocol, "stdio");
          peerServer.registerChannel(
            "fixture",
            ProxyChannel.fromService({
              readCatalog: () => source.getView(),
              readRule: (workspace: LCodeWorkspaceRef) =>
                settings.combination(workspace, {
                  action: "inspect",
                  sessionId: "session",
                  target: "combinationRule",
                }),
            }),
          );
        });
      });
      setImmediate(() =>
        stdout.write(
          JSON.stringify({
            type: "lcode-hello",
            version: "fixture",
            platform: "linux",
            arch: "x64",
            pid: 1,
            capabilities: {
              providerAccountRelay: supportsRelay,
              remoteTaskContinuation: supportsContinuation,
            },
          }) + "\n",
        ),
      );
      return { stdin, stdout, stderr, onClose: close.event };
    },
    upload: async () => {
      throw new Error("unexpected deploy");
    },
    exists: async () => false,
    readFile: async () => "",
    dispose() {
      disposed++;
      peerClient?.dispose();
      peerServer?.dispose();
      protocol?.dispose();
      stdin.destroy();
      stdout.destroy();
      stderr.destroy();
    },
  };
  t.after(() => {
    if (!disposed) backend.dispose();
    close.dispose();
  });
  t.mock.method(console, "log", () => {});
  return {
    backend,
    relay,
    commands,
    close,
    stdin,
    disposed: () => disposed,
    relayDisposed: () => relayDisposed,
  };
}

test(
  "production remote connect launches the relay flag and initializes both RPC directions",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t);
    const connection = await connectRemote(f.backend, {
      skipDeploy: true,
      providerAccountRelay: f.relay,
    });
    assert.ok(f.commands[0]!.includes(`${PROVIDER_ACCOUNT_RELAY_ENV}='1'`));
    const catalog = await connection.client
      .getChannel("fixture")
      .call<{ revision: number; accounts: { channelId: string }[] }>("readCatalog", []);
    assert.equal(catalog.revision, 4);
    assert.equal(catalog.accounts[0]!.channelId, "codex");
    f.close.fire(1);
    assert.ok(f.relayDisposed() > 0);
    await assert.rejects(
      connection.client.getChannel("fixture").call("readCatalog", []),
      /disposed/,
    );
    connection.dispose();
    assert.equal(f.disposed(), 1);
  },
);

test(
  "desktop settings relay confines remote requests to the attached device",
  { timeout: 5000 },
  async (t) => {
    const target = { kind: "wsl", distro: "fixture" } as const;
    const identity = buildRemoteWorkspaceIdentity("/app", target);
    const project = {
      id: "base",
      name: "project",
      primaryFolderPath: "/app",
      sourceFolderPaths: ["/app"],
      workspaceIdentity: identity,
    };
    const localSettings = {
      get: async () =>
        ({ localProjects: [project], locale: "en-US", recentProjects: [] }) as AppSettings,
      mutateProject: async () => assert.fail("unexpected write"),
    };
    const f = fixture(t);
    const connection = await connectRemote(f.backend, {
      skipDeploy: true,
      projectPromptSettings: createProjectPromptSettingsRelay(
        localSettings,
        buildRemoteWorkspaceIdentity("/", target),
      ),
    });
    const read = (workspaceIdentity?: string) =>
      connection.client
        .getChannel("fixture")
        .call<{ snapshot: { content: string } }>("readRule", [
          { workspacePath: "/app", workspaceKey: workspaceIdentity ?? "/app", workspaceIdentity },
        ]);
    try {
      assert.equal((await read(identity)).snapshot.content, "");
      await assert.rejects(read(), /device mismatch/);
      await assert.rejects(
        read(buildRemoteWorkspaceIdentity("/app", { kind: "wsl", distro: "other" })),
        /device mismatch/,
      );
    } finally {
      connection.dispose();
    }
  },
);

test("an older server cannot silently publish an API-only attachment when OAuth relay was requested", async (t) => {
  const f = fixture(t, false);
  await assert.rejects(
    connectRemote(f.backend, { skipDeploy: true, providerAccountRelay: f.relay }),
    /远端 Server 不支持 OAuth/,
  );
  assert.equal(f.disposed(), 1);
  assert.ok(f.relayDisposed() > 0);
});

test("ordinary remote clients remain compatible without the OAuth relay startup flag", async (t) => {
  const f = fixture(t, false);
  const connection = await connectRemote(f.backend, { skipDeploy: true });
  assert.equal(f.commands[0]!.includes(PROVIDER_ACCOUNT_RELAY_ENV), false);
  connection.dispose();
});

test(
  "remote disposal sends stdin EOF before waiting and shares the original close barrier",
  { timeout: 5000 },
  async (t) => {
    const f = fixture(t, false);
    const connection = await connectRemote(f.backend, { skipDeploy: true });
    const closing = connection.disposeAndWait({ timeoutMs: 1000 });
    assert.equal(f.stdin.writableEnded, true);
    assert.equal(f.disposed(), 0, "keep the transport alive until the remote stdio server exits");
    assert.equal(connection.disposeAndWait(), closing);
    f.close.fire(0);
    await closing;
    assert.equal(f.disposed(), 1);
    connection.dispose();
    assert.equal(f.disposed(), 1);
  },
);

test("connect cancelled before detect releases its private relay source", async (t) => {
  const f = fixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    connectRemote(f.backend, {
      skipDeploy: true,
      providerAccountRelay: f.relay,
      signal: controller.signal,
    }),
  );
  assert.equal(f.disposed(), 1);
  assert.equal(f.relayDisposed(), 1);
});

test("stable Desktop identity requests a persistent attachment and requires its capability", async (t) => {
  const f = fixture(t, true, true);
  const connection = await connectRemote(f.backend, {
    skipDeploy: true,
    remoteHostId: "fixture-device",
  });
  assert.match(f.commands[0]!, /LCODE_REMOTE_HOST_ID='fixture-device'/);
  assert.match(f.commands[0]!, / --remote-host-stdio$/);
  connection.dispose();
});

test("legacy servers cannot silently terminate running tasks on a persistent reconnect", async (t) => {
  const f = fixture(t);
  await assert.rejects(
    connectRemote(f.backend, { skipDeploy: true, remoteHostId: "fixture-device" }),
    /任务断连续跑/,
  );
  assert.equal(f.disposed(), 1);
});

test("deployed connections reject stale in-memory server versions instead of running cross-version RPC", async (t) => {
  const f = fixture(t, true, true);
  await assert.rejects(
    connectRemote(f.backend, {
      skipDeploy: true,
      appVersion: "5.9.4",
      providerAccountRelay: f.relay,
      remoteHostId: "fixture-device",
    }),
    /远端 Server 版本不匹配（期望 5\.9\.4，实际 fixture）/,
  );
  assert.equal(f.disposed(), 1);
  assert.equal(f.relayDisposed(), 1);
});
