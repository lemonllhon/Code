import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  BROKER_CAPABILITY_ENV,
  BROKER_GENERATION_ENV,
  createHelperBootstrapCredentials,
  parseHelperBootstrapRequest,
} from "../broker.js";
import { macSocketPeerPid, readBootstrapFrame } from "../../helper/macos-bootstrap-channel.js";

const exec = promisify(execFile);
export function createCredentialFreeHelperEnv(env = process.env) {
  const childEnv = { ...env };
  delete childEnv.LCODE_CUA_PLUGIN_AUTHORITY;
  delete childEnv[BROKER_CAPABILITY_ENV];
  delete childEnv[BROKER_GENERATION_ENV];
  return childEnv;
}

// 直接 spawn 会让 TCC 将常驻进程归给 LCode。Launch Services 返回所选 .app 的真实实例；
// 固定 JXA 只调用 AppKit，路径与参数通过 argv 传递，不向 Finder 发送 Apple Events。
const workspaceScript = `
ObjC.import("AppKit");
function run(argv) {
  const [action, path, bundle, ...args] = argv;
  let app;
  if (action === "launch") {
    const config = $.NSMutableDictionary.alloc.init;
    config.setObjectForKey($(args), $.NSWorkspaceLaunchConfigurationArguments);
    app = $.NSWorkspace.sharedWorkspace.launchApplicationAtURLOptionsConfigurationError(
      $.NSURL.fileURLWithPath(path), $.NSWorkspaceLaunchNewInstance |
      $.NSWorkspaceLaunchWithoutActivation | $.NSWorkspaceLaunchAsync, config, Ref());
  } else {
    app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0]));
  }
  if (!app || app.isNil() || ObjC.unwrap(app.bundleIdentifier) !== bundle ||
      !app.bundleURL.URLByResolvingSymlinksInPath.path.isEqualToString(
        $.NSURL.fileURLWithPath(path).URLByResolvingSymlinksInPath.path)) {
    throw Error("Unexpected application instance");
  }
  const instance = String(app.launchDate.timeIntervalSince1970);
  if (action === "launch") return JSON.stringify({pid: app.processIdentifier, instance});
  if (instance === args[1]) app.forceTerminate;
}`;

async function launchWithWorkspace(identity, args, timeout) {
  const base = ["-l", "JavaScript", "-e", workspaceScript, "--"];
  const id = [identity.appPath, identity.bundleId];
  const { stdout } = await exec("/usr/bin/osascript", [...base, "launch", ...id, ...args], {
    timeout,
    maxBuffer: 4096,
  }).catch(() => {
    throw new Error("Launch Services could not open the installed Computer Use Helper.");
  });
  const { pid, instance } = JSON.parse(stdout);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !instance)
    throw new Error("Invalid Launch Services identity.");
  return {
    pid,
    terminate: () =>
      exec("/usr/bin/osascript", [...base, "stop", ...id, String(pid), instance], {
        timeout: 5000,
      }),
  };
}

async function readBootstrapStartupFailure(args, startedAt) {
  const index = Array.isArray(args) ? args.indexOf("--exit-log") : -1;
  const exitLogPath = index >= 0 && typeof args[index + 1] === "string" ? args[index + 1] : "";
  if (!exitLogPath) return undefined;
  try {
    const content = await readFile(exitLogPath, "utf8");
    const lines = content.trim().split("\n").reverse();
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        const ts = typeof entry?.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
        if (Number.isFinite(ts) && ts < startedAt - 1000) continue;
        if (entry?.event === "startup_failed" && typeof entry.error === "string" && entry.error) {
          return entry.error.slice(0, 300);
        }
      } catch {
        // 忽略不完整的日志行，继续向前回溯有效记录。
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function launchManagedMacHelper(options) {
  const { identity, args, timeoutMs, credential } = options;
  const startedAt = Date.now();
  const directory = process.platform === "win32" ? undefined : await mkdtemp("/tmp/lcode-cu-");
  const path = directory ? join(directory, "bootstrap") : "\\\\.\\pipe\\lcode-cu-" + randomUUID();
  const server = createServer();
  const controller = new AbortController();
  const signal = controller.signal;
  const accepted = once(server, "connection", { signal });
  accepted.catch(() => {});
  const timer = setTimeout(
    () => controller.abort(new Error("Helper bootstrap timed out.")),
    timeoutMs,
  );
  // Launch Services 与连接可以按任一顺序完成。仅保留一个候选，未验证的连接不接收任何凭据。
  let stream;
  let instance;
  signal.addEventListener("abort", () => stream?.destroy(), { once: true });
  server.on("connection", (socket) => {
    socket.on("error", () => {});
    if (stream || signal.aborted) return socket.destroy();
    stream = socket;
  });
  try {
    server.listen(path);
    await once(server, "listening", { signal });
    instance = await (options.launch ?? launchWithWorkspace)(
      identity,
      [...args, "--mac-bootstrap", path],
      timeoutMs,
    );
    signal.throwIfAborted();
    const [socket] = await accepted;
    const pid = instance.pid;
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid Helper process identity.");
    if ((await (options.peerPid ?? macSocketPeerPid)(socket)) !== pid)
      throw new Error("Unexpected Helper peer.");
    const request = parseHelperBootstrapRequest(await readBootstrapFrame(socket));
    if (!request || request.pid !== pid) throw new Error("Invalid Helper bootstrap challenge.");
    const response = createHelperBootstrapCredentials({ ...credential, pid, nonce: request.nonce });
    await new Promise((resolve, reject) =>
      socket.end(JSON.stringify(response) + "\n", (err) => (err ? reject(err) : resolve())),
    );
    return {
      pid,
      bundleId: identity.bundleId,
      executablePath: identity.executablePath,
      terminate: instance.terminate,
    };
  } catch (error) {
    await instance?.terminate?.().catch(() => {});
    if (error instanceof Error && error.message === "Incomplete Helper bootstrap frame.") {
      const reason = await readBootstrapStartupFailure(args, startedAt);
      if (reason) throw new Error(`${error.message} (${reason})`, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await new Promise((resolve) => server.close(resolve));
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
