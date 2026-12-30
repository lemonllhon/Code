import { createHash } from "node:crypto";
import { once } from "node:events";
import { constants, open } from "node:fs/promises";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { CuaHelperError } from "../broker/broker-protocol.js";
import { InputReleaseError } from "./producer/producer-errors.js";

// 释放未确认时强持有系统句柄，禁止 GC、队列清空或旧接管回执提前让渡输入权。
const unconfirmed = new Set();

async function claimPipe(path) {
  const id = createHash("sha256").update(path.toLowerCase()).digest("hex");
  const server = createServer((socket) => socket.destroy());
  // 管道只占用唯一名字，不接受控制请求，也不会阻止 Helper 在异常释放后退出。
  server.listen({ path: `\\\\.\\pipe\\lcode-cua-input-${id}`, exclusive: true });
  await once(server, "listening");
  server.unref();
  return () => new Promise((resolve) => server.close(resolve));
}

let flock;
async function claimFile(path) {
  if (!flock) {
    const { default: koffi } = await import("koffi");
    flock = koffi.load(null).func("int flock(int, int)");
  }
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags, 0o600);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || info.mode & 0o077) {
      throw new Error("Invalid device lock file");
    }
    // macOS 与 Linux 的 LOCK_EX | LOCK_NB。仅关闭自己的描述符，不 unlink 以免产生两把锁。
    if (flock(file.fd, 2 | 4) !== 0) throw new Error("Device lock unavailable");
    return () => file.close();
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function withDeviceLease(work, path) {
  let release;
  try {
    const key = path ?? join(userInfo().homedir, ".lcode-cua-input.lock");
    release = await (process.platform === "win32" ? claimPipe(key) : claimFile(key));
  } catch {
    throw new CuaHelperError("Computer Use could not acquire exclusive desktop input.", {
      code: "controller_busy",
      possiblySent: false,
      retryable: false,
    });
  }
  try {
    return await work();
  } catch (error) {
    if (error instanceof InputReleaseError) unconfirmed.add(release);
    throw error;
  } finally {
    if (!unconfirmed.has(release)) await release();
  }
}
