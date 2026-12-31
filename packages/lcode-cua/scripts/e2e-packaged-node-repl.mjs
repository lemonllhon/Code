// 打包链真机自检：使用包内 Electron Node、CLI、官方 node_repl 和真实 Helper。
// 默认验证进程、版本、鉴权与测试会话停止。界面读写必须显式启用且只能定位测试自建的窗口。
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  assertPackagedHelperIdentity,
  exerciseFixture,
  launchFixture,
  resolvePackagedProbe,
} from "./packaged-fixture.mjs";
import { readPinnedCuaHelperReleaseConfig } from "../../../scripts/cua-helper-release-registry.mjs";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  BROKER_GENERATION_ENV,
  createHelperBootstrapCredentials,
  mintBrokerSocketPath,
  parseHelperBootstrapRequest,
  probeHelperHealth,
} from "../src/broker/broker.js";
import {
  HELPER_ADDON_ENV,
  HELPER_CONTROL_PROTOCOL,
} from "../src/contracts/broker-helper-constants.js";
import { findOfficialCuaFrameContentPair } from "../src/contracts/frame-contract.js";

const ENABLE_ENV = "LCODE_CUA_PACKAGED_NODE_REPL_E2E";
const BROKER_SOCKET_ENV = "LCODE_CUA_PERMISSION_BROKER_SOCKET";
const PLUGIN_AUTHORITY_ENV = "LCODE_CUA_PLUGIN_AUTHORITY";
const NODE_REPL_HOST_ENV = "LCODE_CUA_NODE_REPL_HOST";
const PLUGIN_ID_ENV = "LCODE_PLUGIN_ID";
const OFFICIAL_CUA_PLUGIN_ID = "computer-use@lcode-plugins-official";
const MCP_PROTOCOL_VERSION = "2026-07-28";

if (process.env[ENABLE_ENV] !== "1") {
  console.log(`e2e-packaged-node-repl: skipped (set ${ENABLE_ENV}=1 after packaging)`);
  process.exit(0);
}

const isMac = process.platform === "darwin";
const desktop = resolve(import.meta.dirname, "../../desktop");
const arch = process.env.LCODE_TARGET_ARCH || process.arch;
const { executable, resourcesRoot, helperRoot, helperExecutable } = resolvePackagedProbe(
  resolve(desktop, process.env.LCODE_DESKTOP_DIST_DIR || "dist"),
  process.platform,
  arch,
);
const helperEntry = resolve(helperRoot, "helper-entry.js");
const helperAddon = resolve(helperRoot, "xa11y-native-loader.js");
const glmRoot = resolve(resourcesRoot, "glm");
const agentEntry = resolve(glmRoot, "lcode.cjs");
const nodeReplServer = resolve(glmRoot, "packages", "node-repl-host", "dist", "mcp", "server.js");
const cuaPluginRoot = resolve(glmRoot, "packages", "lcode-cua-plugin");
const cuaClient = resolve(cuaPluginRoot, "scripts", "computer-use-client.mjs");

const requiredArtifacts = [
  executable,
  agentEntry,
  nodeReplServer,
  cuaClient,
  ...(isMac ? [helperExecutable] : [helperEntry, helperAddon]),
];
for (const artifact of requiredArtifacts) await access(artifact);

const directory = await mkdtemp(join(isMac ? "/tmp" : tmpdir(), "lcode-cua-e2e-"));
const socketPath = mintBrokerSocketPath({ dir: directory });
const capability = randomBytes(32).toString("base64url");
const generation = 0;
const baseEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) =>
        value !== undefined && !/^LCODE_CUA_|^NODE_OPTIONS$|^ELECTRON_RUN_AS_NODE$/iu.test(name),
    ),
  ),
  LCODE_HOME: join(directory, "lcode"),
  LCODE_DATA_BASE_DIR: directory,
};
// 校验真实 CLI 的环境清理、受信任插件恢复和 Worker 隔离，只收一帧，不在用户屏幕显示。
const overlayPath = mintBrokerSocketPath({ dir: directory });
const overlayToken = randomBytes(32).toString("hex");
const sessionId = randomUUID();
let acceptFrame;
const received = new Promise((resolve) => {
  acceptFrame = resolve;
});
const overlay = createServer((socket) => {
  let data = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    data += chunk;
  });
  socket.on("end", () => acceptFrame(data));
});
let client, fixture, helper;
try {
  await new Promise((resolve, reject) => {
    overlay.once("error", reject);
    overlay.listen(overlayPath, resolve);
  });
  // CI 的 Node 测试器不是已安装应用的 Electron NodeService，不能使用 Launch Services
  // 授权流程。启动归档内 SEA，复用 Helper 的父子 IPC 凭据握手，不请求系统权限。
  const args = ["--socket", socketPath, "--parent-pid", String(process.pid)];
  helper = spawn(isMac ? helperExecutable : executable, isMac ? args : [helperEntry, ...args], {
    cwd: helperRoot,
    env: isMac
      ? baseEnv
      : { ...baseEnv, ELECTRON_RUN_AS_NODE: "1", [HELPER_ADDON_ENV]: helperAddon },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    windowsHide: true,
  });
  await waitForHelperReady();
  const { version } = await readPinnedCuaHelperReleaseConfig();
  const health = await probeHelperHealth(socketPath, { capability, generation });
  assertPackagedHelperIdentity(health, helper.pid, version);
  console.log(`e2e-packaged-node-repl: verified Helper ${version} (${process.platform}-${arch})`);
  if (process.env.LCODE_CUA_PACKAGED_UI_E2E === "1") {
    fixture = await launchFixture(directory, "LCode-" + randomUUID());
  }
  const transport = new StdioClientTransport({
    command: executable,
    args: [agentEntry, "__lcode-plugin-host", nodeReplServer],
    cwd: directory,
    env: {
      ...baseEnv,
      ELECTRON_RUN_AS_NODE: "1",
      LCODE_RUNTIME_ENV: "production",
      [BROKER_SOCKET_ENV]: socketPath,
      [PLUGIN_AUTHORITY_ENV]: capability,
      [BROKER_GENERATION_ENV]: String(generation),
      [NODE_REPL_HOST_ENV]: "1",
      [PLUGIN_ID_ENV]: OFFICIAL_CUA_PLUGIN_ID,
      LCODE_CUA_PLUGIN_ROOT: cuaPluginRoot,
      LCODE_CUA_OVERLAY_SOCKET: overlayPath,
      LCODE_CUA_OVERLAY_TOKEN: overlayToken,
      ...(process.platform === "win32"
        ? {
            LCODE_CUA_NATIVE_BINARY_PATH: resolve(
              resourcesRoot,
              "tools/lcode-cua-native/lcode-cua-native.exe",
            ),
          }
        : {}),
    },
    stderr: "pipe",
  });

  transport.stderr?.resume();
  client = new Client(
    { name: "lcode-packaged-cua-e2e", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: MCP_PROTOCOL_VERSION } } },
  );
  await client.connect(transport, { timeout: 20_000 });

  // 回归覆盖点：CLI 入口会先把 socket + authority 从 process.env 成组清洗。官方 plugin-host
  // 必须在 node_repl main() 捕获 runtime 前成组恢复二者；历史实现只恢复 socket，最终稳定返回
  // "Computer Use is unavailable for this node_repl session"。真实调用穿透整条链才能证明修复。
  const bootstrapCode = `
const root = process.env.LCODE_CUA_PLUGIN_ROOT;
if (!root) throw new Error("LCODE_CUA_PLUGIN_ROOT is missing");
const { join } = await import("node:path");
const { pathToFileURL } = await import("node:url");
const { setupComputerUseRuntime } = await import(
  pathToFileURL(join(root, "scripts", "computer-use-client.mjs")).href
);
await setupComputerUseRuntime({ globals: globalThis });
`;

  const testClick = fixture && process.platform === "win32";
  const clickCode = testClick
    ? `
const fresh = await agent.computerUse.computer.get_app_state({ app_ref: ref, disable_diffing: true });
if (fresh?.window?.title !== fixture.title || fresh?.app?.pid !== fixture.pid) throw new Error("Unexpected test window");
const buttons = fresh.elements.filter(e => e.name === "CUA Fixture" && e.actions?.includes("press"));
if (buttons.length !== 1 || !Number.isSafeInteger(buttons[0].index)) throw new Error("Missing fixture button");
// 严格限定已观察的测试按钮和可访问性动作，不能向其他前台窗口派发键鼠事件。
const pressed = await agent.computerUse.computer.left_click({
  app_ref:ref, target: {type:"element", index: buttons[0].index}, strategy:"a11y"
});
if (pressed.action_sent !== true) throw new Error("Fixture press failed");
`
    : 'await agent.computerUse.computer.highlightScreen({id:"packaged-test", x:10, y:20, width:60, height:40});';
  const exercise = fixture
    ? `
const fixture = ${JSON.stringify(fixture.target)};
const ref = await (${exerciseFixture.toString()})(agent.computerUse.computer, fixture);
const app = await agent.computerUse.getApp(ref);
const observation = await app.getAXStateAndScreenshot({disableDiffing:true});
if (!observation?.state || !ArrayBuffer.isView(observation.screenshot)) throw new Error("Missing test-window observation");
`
    : "";
  const code = `${bootstrapCode}
${exercise}
if (process.env.LCODE_CUA_NATIVE_BINARY_PATH || process.env.LCODE_CUA_OVERLAY_TOKEN || process.env.LCODE_CUA_OVERLAY_SOCKET) throw new Error("worker inherited overlay credentials");
${clickCode}
await agent.computerUse.stop("packaged self-test");
nodeRepl.write("CUA_SESSION_STOPPED");
`;
  const result = await client.callTool(
    {
      name: "js",
      arguments: { code, title: "Validate packaged Computer Use", timeout_ms: 30000 },
      _meta: {
        "com.zcode/request-context": {
          runtime_scope: "main",
          session_id: sessionId,
          workspace_key: directory,
          workspace_path: directory,
          client_mode: "desktop-continuous",
          delivery_kind: "desktop-continuous",
        },
      },
    },
    { timeout: 45_000 },
  );
  assert.notEqual(result.isError, true, describeMcpFailure(result));
  assert.ok(
    result.content.some(
      (block) => block.type === "text" && block.text.includes("CUA_SESSION_STOPPED"),
    ),
    "Packaged Helper did not finish the test session",
  );
  const frame = JSON.parse(
    await Promise.race([
      received,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("No packaged overlay frame")), 3000).unref();
      }),
    ]),
  );
  assert.ok(frame.token === overlayToken, "Unexpected overlay credentials");
  assert.equal(frame.sessionId, sessionId);
  if (testClick) {
    const [move, ripple, box] = frame.events;
    assert.equal(move.kind, "cursorMove");
    assert.equal(ripple.kind, "clickRipple");
    assert.equal(ripple.label, "点击");
    assert.equal(box.kind, "highlightBox");
    assert.equal(ripple.x, Math.round(box.x + box.width / 2));
    assert.equal(ripple.y, Math.round(box.y + box.height / 2));
    await fixture.verifyClick();
  } else {
    assert.equal(frame.events[0].kind, "highlightBox");
    assert.equal(frame.events[0].id, "packaged-test");
  }
  if (fixture) {
    const pair = findOfficialCuaFrameContentPair(result.content);
    assert.ok(pair, "Missing test-window screenshot");
    const png = Buffer.from(pair.image.data, "base64");
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(await fixture.read(), fixture.target.value);
  }
  console.log(
    `e2e-packaged-node-repl: ${process.platform}-${arch} ${fixture ? "window, input, screenshot and stop" : "authenticated overlay and stop"} passed`,
  );
} finally {
  try {
    overlay.close();
    await Promise.all([client?.close(), fixture?.close()]);
  } finally {
    try {
      if (helper?.exitCode === null && helper.signalCode === null && helper.pid) {
        if (helper.connected)
          helper.send({ protocol: HELPER_CONTROL_PROTOCOL, type: "shutdown" }, () => {});
        try {
          await waitForHelperExit(3000);
        } catch {
          helper.kill();
          await waitForHelperExit(3000);
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

function describeMcpFailure(result) {
  // Bug 根因：失败时直接序列化真实应用树和截图，会把用户界面内容写进 CI 日志。
  // 这里只保留诊断所需的块类型与长度；原始内容始终留在进程内。
  const content = Array.isArray(result?.content)
    ? result.content.map((block) => ({
        type: block?.type,
        ...(block?.type === "image"
          ? {
              dataLength: typeof block.data === "string" ? block.data.length : 0,
              mimeType: block.mimeType,
            }
          : { textLength: typeof block?.text === "string" ? block.text.length : 0 }),
      }))
    : undefined;
  return JSON.stringify({ content, isError: result?.isError });
}

function waitForHelperReady(timeoutMs = 15_000) {
  return new Promise((resolveReady, rejectReady) => {
    let bootstrapped = false;
    const timer = setTimeout(
      () => fail(new Error("Packaged Helper did not report ready before the deadline.")),
      timeoutMs,
    );
    const cleanup = () => {
      clearTimeout(timer);
      helper.off("message", onMessage);
      helper.off("error", onError);
      helper.off("exit", onExit);
    };
    const fail = (error) => {
      cleanup();
      rejectReady(error);
    };
    const onMessage = (message) => {
      if (message?.protocol !== HELPER_CONTROL_PROTOCOL) return;
      if (message.type === "bootstrap_request") {
        const request = parseHelperBootstrapRequest(message);
        if (bootstrapped || !request || request.pid !== helper.pid) {
          fail(new Error("Packaged Helper returned an invalid credential bootstrap challenge."));
          return;
        }
        bootstrapped = true;
        try {
          helper.send(
            createHelperBootstrapCredentials({
              pid: request.pid,
              nonce: request.nonce,
              capability,
              generation,
            }),
            (error) => {
              if (error) fail(error);
            },
          );
        } catch (error) {
          fail(error);
        }
        return;
      }
      if (message.type === "error") {
        fail(new Error("Packaged Helper reported a startup error."));
        return;
      }
      if (message.type !== "ready") return;
      if (!bootstrapped || message.pid !== helper.pid || message.socketPath !== socketPath) {
        fail(new Error("Packaged Helper returned an invalid ready message."));
        return;
      }
      cleanup();
      resolveReady();
    };
    const onError = (error) => fail(error);
    const onExit = (code, signal) =>
      fail(
        new Error(
          `Packaged Helper exited before ready (code=${String(code)}, signal=${String(signal)}).`,
        ),
      );
    helper.on("message", onMessage);
    helper.once("error", onError);
    helper.once("exit", onExit);
  });
}

function waitForHelperExit(timeoutMs = 10_000) {
  if (helper.exitCode !== null || helper.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      helper.off("exit", onExit);
      rejectExit(new Error("Packaged Helper did not exit before the deadline."));
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolveExit();
    };
    helper.once("exit", onExit);
  });
}
