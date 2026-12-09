import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LCODE_VERSION } from "@lcode/shared";

export interface RemoteHostEndpoint {
  directory: string;
  socketPath: string;
  lockPath: string;
}

/** A stable execution owner is scoped to the Desktop identity, server version and remote OS user. */
export async function prepareRemoteHostEndpoint(input: {
  dataRoot: string;
  hostId: string;
  environment: string;
  version?: string;
  temporaryRoot?: string;
}): Promise<RemoteHostEndpoint> {
  if (!input.hostId.trim() || input.hostId.length > 256)
    throw new Error("Invalid remote Host identity");
  const root = await realpath(
    input.temporaryRoot ?? (process.platform === "win32" ? tmpdir() : "/tmp"),
  );
  // 修复原因：端点键原先未纳入服务端版本，升级并重新部署 lcode-server.cjs 后，
  // 新版 --remote-host-stdio 仍会复用内存中常驻的旧版 daemon（如 5.9.4 连上 5.8.8）。
  // 将版本纳入端点哈希可在不强杀旧版活跃任务的前提下实现跨版本平滑切换，同版本断线重连仍复用同一端点。
  const resolvedVersion = input.version?.trim() || LCODE_VERSION;
  const key = createHash("sha256")
    .update(JSON.stringify([input.dataRoot, input.hostId, input.environment, resolvedVersion]))
    .digest("hex")
    .slice(0, 24);
  const directory = join(root, `lcode-host-${process.getuid?.() ?? "user"}-${key}`);
  await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  ) {
    throw new Error("Remote Host endpoint is not private to the current user");
  }
  return {
    directory,
    socketPath:
      process.platform === "win32" ? `\\\\.\\pipe\\lcode-host-${key}` : join(directory, "rpc.sock"),
    lockPath: join(directory, "owner"),
  };
}
