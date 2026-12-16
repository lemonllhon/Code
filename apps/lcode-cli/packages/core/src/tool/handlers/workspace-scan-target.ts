import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isRelativeLspPath } from "@lcode/shared";
import type { ToolExecutionContext } from "../execution-context.js";
import { projectPathApi } from "../project-routing.js";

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
 * - 根因：Windows 等大小写不敏感文件系统上 `["a.ts", "A.ts"]` 指向同一实际文件，原先仅按输入字符串去重导致文件与错误双倍计数。
 * - 修复依据：在本地文件系统经 realpath 解析磁盘真实大小写与目标身份，既消除同文件异名重复统计，又保留 Linux 等区分大小写文件系统的独立文件语义。
 */
export function createScanTargetResolver(context: ToolExecutionContext) {
  const { workspaceRoot } = context;
  const api = projectPathApi(workspaceRoot);
  const realRootPromise = !context.remoteSessionId
    ? realpath(workspaceRoot).catch(() => undefined)
    : Promise.resolve(undefined);
  const cache = new Map<string, Promise<CanonicalScanTarget>>();

  return (rawName: string): Promise<CanonicalScanTarget> => {
    const cached = cache.get(rawName);
    if (cached) return cached;
    const pending = (async (): Promise<CanonicalScanTarget> => {
      const abs = api.resolve(workspaceRoot, rawName);
      const fallbackRel = api.relative(workspaceRoot, abs).replaceAll("\\", "/");
      if (
        !isRelativeLspPath(rawName) ||
        !isRelativeLspPath(fallbackRel) ||
        !fallbackRel ||
        fallbackRel.length > 1024
      ) {
        return {
          valid: false,
          filePath: abs,
          verifyPath: abs,
          file_path: fallbackRel,
          onDisk: false,
        };
      }
      if (!context.remoteSessionId) {
        const [realRoot, realFile] = await Promise.all([
          realRootPromise,
          realpath(abs).catch(() => undefined),
        ]);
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

/** 远程无本地租约（或自定义端口）时，按 sourceHash 终态重读复核已扫描文件未在中途变更。 */
export async function verifyFallbackScannedSnapshots(
  context: ToolExecutionContext,
  scannedHashes: ReadonlyMap<string, { hash: string; onDisk: boolean }>,
): Promise<void> {
  const { abortSignal: signal } = context;
  for (const [verifyPath, snapshot] of scannedHashes) {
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
  }
}
