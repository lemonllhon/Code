import { createHash } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RemoteHostEndpoint {
  directory: string;
  socketPath: string;
  lockPath: string;
}

/** A stable execution owner is scoped to the Desktop identity and remote OS user. */
export async function prepareRemoteHostEndpoint(input: {
  dataRoot: string;
  hostId: string;
  environment: string;
  temporaryRoot?: string;
}): Promise<RemoteHostEndpoint> {
  if (!input.hostId.trim() || input.hostId.length > 256)
    throw new Error("Invalid remote Host identity");
  const root = await realpath(
    input.temporaryRoot ?? (process.platform === "win32" ? tmpdir() : "/tmp"),
  );
  const key = createHash("sha256")
    .update(JSON.stringify([input.dataRoot, input.hostId, input.environment]))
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
