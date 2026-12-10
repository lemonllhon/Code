import { createConnection } from "node:net";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  createHelperBootstrapRequest,
  parseHelperBootstrapCredentials,
} from "../broker/broker-protocol.js";
import { HELPER_APP_NAME } from "../contracts/broker-helper-constants.js";

const exec = promisify(execFile);
const desktopIds = new Map([
  ["LCode", "dev.lcode.app"],
  ["LCode Preview", "dev.lcode.app.preview"],
]);

// Darwin sys/un.h: SOL_LOCAL=0，LOCAL_PEERPID=2。只从活连接的内核凭据读 PID。
export async function macSocketPeerPid(socket) {
  const { default: koffi } = await import("koffi");
  const lib = koffi.load("/usr/lib/libSystem.B.dylib");
  const get = lib.func("int getsockopt(int, int, int, void *, void *)");
  const value = Buffer.alloc(4);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(4);
  const fd = socket._handle?.fd;
  if (
    !Number.isInteger(fd) ||
    fd < 0 ||
    get(fd, 0, 2, value, size) !== 0 ||
    size.readUInt32LE() !== 4 ||
    value.readInt32LE() <= 0
  ) {
    throw new Error("Cannot authenticate the macOS bootstrap peer.");
  }
  return value.readInt32LE();
}

async function processPath(pid) {
  const { default: koffi } = await import("koffi");
  const pathForPid = koffi
    .load("/usr/lib/libproc.dylib")
    .func("int proc_pidpath(int, void *, uint32_t)");
  const path = Buffer.alloc(4096);
  if (pathForPid(pid, path, path.length) <= 0) throw new Error("Cannot resolve the LCode process.");
  return realpath(path.toString("utf8", 0, path.indexOf(0)));
}

async function signedCodeHash(bundle) {
  const { stderr } = await exec("/usr/bin/codesign", [
    "-d",
    "--verbose=4",
    "--arch",
    process.arch === "arm64" ? "arm64" : "x86_64",
    bundle,
  ]);
  const hash = /^CDHash=([a-f0-9]{40})$/mu.exec(stderr)?.[1];
  if (!hash) throw new Error("Missing signed macOS code identity.");
  return hash;
}

function identifyMacHost(host, command) {
  const nodeService = /(?:^|\s)--utility-sub-type=(?:electron|node)\.mojom\.NodeService(?:\s|$)/u;
  if (!nodeService.test(command)) throw new Error("Expected the LCode desktop Node service.");
  for (const [name, bundleId] of desktopIds) {
    const suffix = `/Contents/Frameworks/${name} Helper.app/Contents/MacOS/${name} Helper`;
    if (host.endsWith(suffix)) return { app: host.slice(0, -suffix.length), name, bundleId };
  }
  throw new Error("Expected the installed LCode desktop Host.");
}

async function verifyMacHost(pid) {
  const host = await processPath(pid);
  const { stdout } = await exec("/bin/ps", ["-ww", "-p", String(pid), "-o", "ppid=,command="]);
  const { app, name, bundleId } = identifyMacHost(host, stdout);
  const parent = Number(/^\s*(\d+)\s/u.exec(stdout)?.[1]);
  if (
    !Number.isSafeInteger(parent) ||
    parent <= 1 ||
    (await processPath(parent)) !== join(app, "Contents/MacOS", name)
  ) {
    throw new Error("The desktop Host is not owned by the running LCode app.");
  }
  // ad-hoc 的 identifier 本身可由其他应用声明。验证实际运行的父子进程和安装包；
  // 标准安装目录以外的副本还需要用户确认具体路径，不能仅凭应用名称静默接入。
  const [mainHash, hostHash, helperHash] = await Promise.all([
    signedCodeHash(app),
    signedCodeHash(host),
    signedCodeHash(join(app, "Contents/Resources/cua-helper", HELPER_APP_NAME)),
  ]);
  const checkLive = (processId, hash) =>
    exec("/usr/bin/codesign", ["--verify", `-R=cdhash H"${hash}"`, String(processId)]);
  await Promise.all([
    checkLive(parent, mainHash),
    checkLive(pid, hostHash),
    checkLive(process.pid, helperHash),
    exec("/usr/bin/codesign", ["--verify", "--strict", `-R=identifier "${bundleId}"`, app]),
  ]);
  if (app !== `/Applications/${name}.app`) {
    // 参数通过 argv 传入固定脚本，不拼接可执行的 AppleScript。
    await exec(
      "/usr/bin/osascript",
      [
        "-e",
        [
          "on run argv",
          'display dialog ("Allow this LCode installation to connect to LCode Computer Use?" & return & item 1 of argv) buttons {"Cancel", "Allow"} default button "Cancel" cancel button "Cancel" with title "LCode Computer Use"',
          "end run",
        ].join("\n"),
        app,
      ],
      { timeout: 20000 },
    );
  }
}

export async function readBootstrapFrame(socket) {
  let bytes = Buffer.alloc(0);
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    if (bytes.length + chunk.length > 8192) throw new Error("Oversize Helper bootstrap frame.");
    bytes = Buffer.concat([bytes, chunk]);
    const end = bytes.indexOf(10);
    if (end < 0) continue;
    if (end !== bytes.length - 1) break;
    return JSON.parse(bytes.toString("utf8", 0, end));
  }
  throw new Error("Incomplete Helper bootstrap frame.");
}

export async function receiveMacBootstrap(path, parentPid, options = {}) {
  const socket = createConnection(path);
  const timer = setTimeout(() => socket.destroy(new Error("Helper bootstrap timed out.")), 30000);
  socket.on("error", () => {});
  try {
    await once(socket, "connect");
    if ((await macSocketPeerPid(socket)) !== parentPid) throw new Error("Unexpected Host PID.");
    await verifyMacHost(parentPid);
    const request = createHelperBootstrapRequest({ pid: process.pid });
    socket.write(JSON.stringify(request) + "\n");
    const credentials = parseHelperBootstrapCredentials(await readBootstrapFrame(socket));
    if (!credentials || credentials.pid !== request.pid || credentials.nonce !== request.nonce) {
      throw new Error("Invalid Host bootstrap response.");
    }
    return { capability: credentials.capability, generation: credentials.generation };
  } catch (error) {
    // 修复：在销毁 socket 触发 Host 侧 EOF 之前先落盘启动失败原因，避免 Launch Services 模式下吞掉真实报错。
    await options.onError?.(error);
    throw error;
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
