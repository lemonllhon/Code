import { migrateHomeBrandDataRootSync } from "@lcode/shared/node";
import {
  disposeServiceResourcesAndWait,
  getDataBaseDir,
  getAppConfigDir,
} from "@lcode/services/node";
import {
  LCODE_VERSION,
  SERVICE_AUTHORITY_MODE_ENV,
  PROVIDER_ACCOUNT_RELAY_ENV,
  formatLogPrefix,
  formatZodError,
  helloAckMessageSchema,
} from "@lcode/shared";
import type { HelloMessage, HelloAckMessage } from "@lcode/shared";
import { createStdioServer, wrapStdio } from "./stdio.js";
import { prepareRemoteHostEndpoint } from "./remoteHostEndpoint.js";
import { attachRemoteHost, bridgeRemoteHost, launchRemoteHost } from "./remoteHostBridge.js";
import { startRemoteHost } from "./remoteHost.js";
import { acceptRemoteHostAttachment } from "./remoteHostAttachment.js";
import { registerStdioProcessLifecycle } from "./stdio-lifecycle.js";
import { createStdioServices } from "./stdioServices.js";
import { ensureRemoteServerDeviceMid } from "./stdioDeviceMid.js";
import {
  materializeBundledLCodeBuiltinProviderConfig,
  readBundledLCodeBuiltinProviderConfig,
} from "./bundledLCodeBuiltinProviderConfig.js";

// In stdio mode, all logging goes to stderr
const log = (...args: unknown[]) =>
  console.error(formatLogPrefix("lcode-server:stdio", process.pid), ...args);
const stderrConsoleLog = (...args: unknown[]) => console.error(...args);

// stdio 模式下 stdout 只能承载 RPC 帧。
// 之前 services 里的 info/debug 日志仍会走 console.log / console.info，
// 一旦把普通文本写进 stdout，就会直接污染协议流，表现成远程调用一直 pending / loading。
// 这里在 entry 层统一把普通 console 输出重定向到 stderr，确保所有服务日志都不会再打坏 RPC。
console.log = stderrConsoleLog;
console.info = stderrConsoleLog;
console.warn = stderrConsoleLog;
console.debug = stderrConsoleLog;

// --version flag: print version and exit (used by deploy version check)
if (process.argv.includes("--version")) {
  process.stdout.write(LCODE_VERSION + "\n");
  process.exit(0);
}

async function main() {
  // 品牌迁移（复制式、幂等）先于 config/任务索引访问：~/.zcode → ~/.lcode。
  migrateHomeBrandDataRootSync(getDataBaseDir());
  // Phase 1: Send hello message
  const hello: HelloMessage = {
    type: "lcode-hello",
    version: LCODE_VERSION,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    capabilities: { providerAccountRelay: true },
  };
  process.stdout.write(JSON.stringify(hello) + "\n");

  // Phase 2: Wait for hello-ack
  const ack = await waitForAck();
  log(`client connected: ${ack.clientId} (v${ack.version})`);

  const services = await initializeServices();
  const stdioServer = createStdioServer(services);
  registerStdioProcessLifecycle({
    stdin: process.stdin,
    signalSource: process,
    log,
    stopRpc: () => stdioServer.stop(),
    // Desktop Host 已经会等待 disposeServiceResourcesAndWait，远端 stdio
    // entry 却仍直接 process.exit，导致其托管的 workspace Agent 来不及完成进程树清理。
    // 远端 server 也是 ServiceCollection owner，退出前必须遵守同一异步回收契约。
    dispose: () => disposeServiceResourcesAndWait(services),
    exit: (code) => process.exit(code),
  });
  // ready 日志必须在退出监听注册之后；否则 SSH 恰好在 ready 后断开时，
  // SIGHUP/SIGTERM 仍可能落入 Node 默认处理并绕过 Agent cleanup。
  log("stdio mode ready");
}

async function initializeServices() {
  // 远端主机没有 Desktop main，没人写 telemetry-state.json，services 发往 LCode endpoint
  // 的请求缺 X-Device-Mid，Start Plan 的 billing/balance 被拒。远端 server 是本机设备身份的
  // 生命周期所有者，必须在 services 创建前确保 deviceMid 存在（详见 stdioDeviceMid.ts）。
  await ensureRemoteServerDeviceMid({ log });

  // Phase 3: Initialize services and start stdio RPC server
  const lcodeBuiltinProviderConfigFilePath = await materializeBundledLCodeBuiltinProviderConfig({
    environmentConfigRoot: getAppConfigDir(),
    content: readBundledLCodeBuiltinProviderConfig(),
  });
  const { authorityModeParseResult, services } = createStdioServices({
    env: process.env,
    lcodeBuiltinProviderConfigFilePath,
  });
  if (authorityModeParseResult.invalidRawValue) {
    log(
      `${SERVICE_AUTHORITY_MODE_ENV}=${authorityModeParseResult.invalidRawValue} 非法，按默认本机 Environment 权威模式启动`,
    );
  }
  return services;
}

async function runPersistentRemoteHost() {
  migrateHomeBrandDataRootSync(getDataBaseDir());
  const endpoint = await prepareRemoteHostEndpoint({
    dataRoot: getAppConfigDir(),
    hostId: process.env.LCODE_REMOTE_HOST_ID ?? "",
    environment: JSON.stringify([
      process.env.LCODE_ENV,
      process.env.LCODE_ENDPOINT_ORIGIN,
      process.env.LCODE_BASE_URL,
      process.env[PROVIDER_ACCOUNT_RELAY_ENV],
    ]),
  });
  if (!process.argv.includes("--remote-host-daemon")) {
    const abort = new AbortController();
    const detach = () => abort.abort(new Error("Remote attachment detached"));
    process.stdin.once("end", detach);
    process.stdin.once("error", detach);
    for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.once(signal, detach);
    const socket = await attachRemoteHost({
      endpoint,
      signal: abort.signal,
      launch: () => launchRemoteHost(endpoint),
    });
    abort.signal.addEventListener("abort", () => socket.destroy(), { once: true });
    if (abort.signal.aborted) socket.destroy();
    await bridgeRemoteHost(process.stdin, process.stdout, socket);
    return;
  }
  const owner = await startRemoteHost({
    endpoint,
    onError: (error) => log("remote attachment error", error),
    createRuntime: async () => {
      const services = await initializeServices();
      return {
        async attach(socket) {
          await acceptRemoteHostAttachment(socket, {
            type: "lcode-hello",
            version: LCODE_VERSION,
            platform: process.platform,
            arch: process.arch,
            pid: process.pid,
            capabilities: { providerAccountRelay: true, remoteTaskContinuation: true },
          });
          const server = createStdioServer(services, wrapStdio(socket, socket));
          socket.resume();
          return server;
        },
        dispose: () => disposeServiceResourcesAndWait(services),
      };
    },
  });
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      void owner.close().then(
        () => process.exit(0),
        (error) => {
          log("Host shutdown failed", error);
          process.exit(1);
        },
      );
    });
  // A transport or SSH shell hangup cannot terminate the execution owner.
  process.on("SIGHUP", () => {});
  log("persistent remote Host ready");
}

function waitForAck(): Promise<HelloAckMessage> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Handshake timeout: no hello-ack received within 10s"));
    }, 10_000);

    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      const newlineIdx = buffer.indexOf("\n");
      if (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        // Remove listener — remaining data in buffer will be consumed by RPC
        process.stdin.removeListener("data", onData);
        clearTimeout(timeout);

        try {
          const rawValue = JSON.parse(line);
          const result = helloAckMessageSchema.safeParse(rawValue);
          if (!result.success) {
            reject(new Error(`Invalid hello-ack: ${formatZodError(result.error)}`));
            return;
          }
          const msg = result.data as HelloAckMessage;
          // If there's remaining data after the newline, push it back
          const remaining = buffer.slice(newlineIdx + 1);
          if (remaining.length > 0) {
            process.stdin.unshift(Buffer.from(remaining, "utf-8"));
          }
          resolve(msg);
        } catch (err) {
          reject(new Error(`Failed to parse hello-ack: ${err}`));
        }
      }
    };

    process.stdin.on("data", onData);
  });
}

const persistent =
  process.argv.includes("--remote-host-stdio") || process.argv.includes("--remote-host-daemon");
(persistent ? runPersistentRemoteHost() : main()).catch((err) => {
  log("fatal:", err);
  process.exit(1);
});
