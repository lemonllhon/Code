import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import type { LspDeliveryLease } from "@lcode/contracts";
import { isRelativeLspPath, type LspResult } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { projectPathApi } from "../project-routing.js";

export type DiagnosticRow = NonNullable<LspResult["diagnostics"]>[number];

export interface CanonicalScanTarget {
  valid: boolean;
  filePath: string;
  verifyPath: string;
  file_path: string;
  onDisk: boolean;
}

export const scanSourceChangedError = () => Object.assign(new Error(), { code: "source_changed" });
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function decodeSourceText(bytes: Uint8Array): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw scanSourceChangedError();
    return text;
  } catch {
    throw scanSourceChangedError();
  }
}

/**
 * 构建单次扫描的规范文件身份解析器：
 * - 根因：此前仅以 `!context.remoteSessionId` 判断是否调用执行端本地 `realpath()`，在跨成员/跨设备路由（`remoteSessionId: undefined` 但挂载目标 `fileSystemPort`）时会被执行端符号链接或目录联接篡改目标路径。
 * - 修复依据：存在 `fileSystemPort` 时仅通过目标文件系统端口 `realpath` 解析身份，缺失或远程/成员路由时绝不回落到执行端宿主 `node:fs/promises.realpath`。
 */
export function createScanTargetResolver(context: ToolExecutionContext) {
  const { workspaceRoot } = context;
  const api = projectPathApi(workspaceRoot);
  const resolveTargetRealpath = async (absPath: string): Promise<string | undefined> => {
    if (context.fileSystemPort) {
      if (typeof context.fileSystemPort.realpath !== "function") return undefined;
      try {
        const res = await context.fileSystemPort.realpath(
          { path: absPath },
          { signal: context.abortSignal },
        );
        return res.path;
      } catch (targetRealpathError) {
        // 目标文件系统路径不存在或暂不支持 realpath 时保持目标逻辑路径，不回退到执行端文件系统。
        void targetRealpathError;
        return undefined;
      }
    }
    if (context.remoteSessionId || context.lspMemberId) return undefined;
    try {
      return await realpath(absPath);
    } catch (localRealpathError) {
      // 本地目标不可达时保持逻辑路径，由后续权限与读取流程统一处理。
      void localRealpathError;
      return undefined;
    }
  };
  const realRootPromise = resolveTargetRealpath(workspaceRoot);
  const cache = new Map<string, Promise<CanonicalScanTarget>>();

  return (rawName: string): Promise<CanonicalScanTarget> => {
    const cached = cache.get(rawName);
    if (cached) return cached;
    const pending = (async (): Promise<CanonicalScanTarget> => {
      const abs = api.resolve(workspaceRoot, rawName);
      const fallbackRel = api.relative(workspaceRoot, abs).replaceAll("\\", "/");
      const rawIsAbs = api.isAbsolute(rawName);
      if (
        !rawIsAbs &&
        (!isRelativeLspPath(rawName) ||
          !isRelativeLspPath(fallbackRel) ||
          !fallbackRel ||
          fallbackRel.length > 1024)
      ) {
        return {
          valid: false,
          filePath: abs,
          verifyPath: abs,
          file_path: fallbackRel,
          onDisk: false,
        };
      }
      const [realRoot, realFile] = await Promise.all([realRootPromise, resolveTargetRealpath(abs)]);
      if (realRoot && realFile) {
        const canonicalRel = api.relative(realRoot, realFile).replaceAll("\\", "/");
        if (!canonicalRel || !isRelativeLspPath(canonicalRel) || canonicalRel.length > 1024) {
          return {
            valid: false,
            filePath: abs,
            verifyPath: realFile,
            file_path: canonicalRel,
            onDisk: false,
          };
        }
        return {
          valid: true,
          filePath: api.resolve(workspaceRoot, canonicalRel),
          verifyPath: realFile,
          file_path: canonicalRel,
          onDisk: true,
        };
      }
      if (!isRelativeLspPath(fallbackRel) || !fallbackRel || fallbackRel.length > 1024) {
        return {
          valid: false,
          filePath: abs,
          verifyPath: abs,
          file_path: fallbackRel,
          onDisk: false,
        };
      }
      return {
        valid: true,
        filePath: abs,
        verifyPath: abs,
        file_path: fallbackRel,
        onDisk: false,
      };
    })();
    cache.set(rawName, pending);
    return pending;
  };
}

/** 终态校验全部本地与远端分组租约；同源远端租约合并至目标端一次原子终审，消除跨 RPC 复核窗口。 */
export async function verifyRetainedScanLeases(
  leases: readonly LspDeliveryLease[],
  signal: AbortSignal,
): Promise<void> {
  const assertAllLeasesCurrent = () => {
    signal.throwIfAborted();
    for (const lease of leases) {
      if (!lease.isCurrent()) throw scanSourceChangedError();
    }
  };
  assertAllLeasesCurrent();
  const localLeases = leases.filter((lease) => !lease.groupKey);
  const groupedLeases = new Map<symbol, LspDeliveryLease[]>();
  for (const lease of leases) {
    if (!lease.groupKey) continue;
    const bucket = groupedLeases.get(lease.groupKey);
    if (bucket) bucket.push(lease);
    else groupedLeases.set(lease.groupKey, [lease]);
  }
  for (const lease of localLeases) {
    assertAllLeasesCurrent();
    await lease.verifySource();
  }
  if (localLeases.length > 1) {
    assertAllLeasesCurrent();
    await Promise.all(localLeases.map((lease) => lease.verifySource()));
  }
  for (const group of groupedLeases.values()) {
    assertAllLeasesCurrent();
    const head = group[0]!;
    if (head.verifyGroup) {
      await head.verifyGroup(group);
    } else {
      for (const lease of group) await lease.verifySource();
      if (group.length > 1) await Promise.all(group.map((lease) => lease.verifySource()));
    }
  }
  assertAllLeasesCurrent();
}

/** 远程无本地租约（或旧目标降级）时，按 sourceHash 执行多文件双重交叉重读，捕捉复核后序文件期间对前序文件的改写。 */
export async function verifyFallbackScannedSnapshots(
  context: ToolExecutionContext,
  scannedHashes: ReadonlyMap<string, { hash: string; onDisk: boolean }>,
): Promise<void> {
  const { abortSignal: signal } = context;
  const checkOne = async (verifyPath: string, snapshot: { hash: string; onDisk: boolean }) => {
    signal.throwIfAborted();
    if (context.fileSystemPort) {
      const bytes = await context.fileSystemPort
        .readBinaryFile({ path: verifyPath, maxBytes: 4_000_000 }, { signal })
        .catch(() => {
          signal.throwIfAborted();
          throw scanSourceChangedError();
        });
      if (sha256(decodeSourceText(bytes.content)) !== snapshot.hash) throw scanSourceChangedError();
    } else if (snapshot.onDisk) {
      const bytes = await readFile(verifyPath, { signal }).catch(() => {
        signal.throwIfAborted();
        throw scanSourceChangedError();
      });
      if (sha256(decodeSourceText(bytes)) !== snapshot.hash) throw scanSourceChangedError();
    }
  };
  for (const [verifyPath, snapshot] of scannedHashes) {
    await checkOne(verifyPath, snapshot);
  }
  if (scannedHashes.size > 1) {
    await Promise.all(
      [...scannedHashes.entries()].map(([verifyPath, snapshot]) => checkOne(verifyPath, snapshot)),
    );
  }
}
