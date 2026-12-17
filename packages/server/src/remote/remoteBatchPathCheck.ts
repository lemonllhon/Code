import type { IRemoteBackend, StdioStream } from "./backend.js";
import { quotePosixPathArg } from "./posixShell.js";

const BATCH_EXISTS_SENTINEL = "__LCODE_BATCH_EXISTS_V1__";
const MAX_PATHS_PER_EXEC_BATCH = 200;

/**
 * 在单次 POSIX `backend.exec` 往返中批量检查远端常规文件是否存在（等价于 `test -f`）。
 *
 * - 真实 SSH / WSL / Docker / Git Bash fixture 输出哨兵头与缺失文件下标，避免文件名字符转义歧义，
 *   将 80+ 次串行 `backend.exists`（~10s RTT）收敛为 1 次远程命令往返（~100ms）。
 * - 若单元测试桩自定义了不执行真实 `/bin/sh` 的空 `exec`，未观测到哨兵头时无损回退逐项 `backend.exists`。
 */
export async function findMissingRemotePaths(
  backend: IRemoteBackend,
  remotePaths: readonly string[],
): Promise<string[]> {
  if (remotePaths.length === 0) {
    return [];
  }
  if (remotePaths.length === 1) {
    const singlePath = remotePaths[0]!;
    return (await backend.exists(singlePath)) ? [] : [singlePath];
  }

  const missingPaths: string[] = [];
  for (let offset = 0; offset < remotePaths.length; offset += MAX_PATHS_PER_EXEC_BATCH) {
    const slice = remotePaths.slice(offset, offset + MAX_PATHS_PER_EXEC_BATCH);
    const batchResult = await tryProbeSliceViaExec(backend, slice);
    if (batchResult === null) {
      return findMissingRemotePathsSerially(backend, remotePaths);
    }
    missingPaths.push(...batchResult);
  }
  return missingPaths;
}

async function tryProbeSliceViaExec(
  backend: IRemoteBackend,
  slice: readonly string[],
): Promise<string[] | null> {
  const lines = [`printf '${BATCH_EXISTS_SENTINEL}\\n'`];
  for (let index = 0; index < slice.length; index += 1) {
    lines.push(`test -f ${quotePosixPathArg(slice[index]!)} || printf '%s\\n' ${index}`);
  }
  lines.push("true");

  try {
    const stream = await backend.exec(lines.join("\n"));
    const { code, stdout } = await collectExecOutput(stream);
    if (code !== 0) {
      return null;
    }
    const outputLines = stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);
    const sentinelIndex = outputLines.indexOf(BATCH_EXISTS_SENTINEL);
    if (sentinelIndex < 0) {
      return null;
    }

    const missing: string[] = [];
    for (const token of outputLines.slice(sentinelIndex + 1)) {
      if (!/^\d+$/u.test(token)) {
        return null;
      }
      const parsedIndex = Number.parseInt(token, 10);
      const targetPath = slice[parsedIndex];
      if (targetPath === undefined) {
        return null;
      }
      missing.push(targetPath);
    }
    return missing;
  } catch (_err) {
    // 自定义测试桩或受限 transport 不支持批量脚本时，回退逐项 backend.exists 保持行为兼容。
    void _err;
    return null;
  }
}

async function findMissingRemotePathsSerially(
  backend: IRemoteBackend,
  remotePaths: readonly string[],
): Promise<string[]> {
  const missing: string[] = [];
  for (const remotePath of remotePaths) {
    if (!(await backend.exists(remotePath))) {
      missing.push(remotePath);
    }
  }
  return missing;
}

function collectExecOutput(stream: StdioStream): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    stream.stdout.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });
    stream.onClose((code) => {
      resolve({ code, stdout });
    });
  });
}
