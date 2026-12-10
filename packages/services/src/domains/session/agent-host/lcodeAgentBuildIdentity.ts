import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { getAgentCompileCacheDir } from "#src/foundation/paths.js";

const MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_SHA256_CACHE_ENTRIES = 16;

export const LCODE_AGENT_COMPILE_CACHE_INJECTED_ENV = "LCODE_AGENT_COMPILE_CACHE_INJECTED";

interface CachedEntryHash {
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

/**
 * 本地 Agent 入口字节摘要缓存（resolvedPath -> { size, mtimeMs, sha256 }）。
 *
 * 根因：跨工作区冷启 CLI 时每次都会流式对 19MB+ 的 lcode.cjs 重新做 SHA-256，叠加冷启准备耗时。
 * 修复依据：先轻量 stat 校验 size 与 mtimeMs，未变化直接命中缓存，文件替换或重建时自动重算。
 */
const agentEntrySha256Cache = new Map<string, CachedEntryHash>();

/** 仅供测试清理进程内缓存。 */
export function resetAgentEntrySha256CacheForTest(): void {
  agentEntrySha256Cache.clear();
}

/** Host 观察到的启动入口字节 hash；未知命令不猜测，不读取或导出命令行中的其它文件。 */
export async function readAgentEntrySha256(command: {
  args?: string[];
  cwd?: string;
}): Promise<string | undefined> {
  const entry = command.args?.[0];
  if (!entry || !/^lcode(?:\.bytecode)?\.cjs$/.test(basename(entry))) return;
  const resolvedPath = resolve(command.cwd ?? process.cwd(), entry);
  try {
    const cached = agentEntrySha256Cache.get(resolvedPath);
    if (cached) {
      const current = await stat(resolvedPath);
      if (
        current.isFile() &&
        current.size <= MAX_ENTRY_BYTES &&
        current.size === cached.size &&
        current.mtimeMs === cached.mtimeMs
      ) {
        return cached.sha256;
      }
      agentEntrySha256Cache.delete(resolvedPath);
    }
    const file = await open(resolvedPath, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || before.size > MAX_ENTRY_BYTES) return;
      const hash = createHash("sha256");
      for await (const chunk of file.createReadStream({ autoClose: false })) hash.update(chunk);
      const after = await file.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) return;
      const sha256 = hash.digest("hex");
      agentEntrySha256Cache.set(resolvedPath, {
        size: after.size,
        mtimeMs: after.mtimeMs,
        sha256,
      });
      while (agentEntrySha256Cache.size > MAX_SHA256_CACHE_ENTRIES) {
        const oldest = agentEntrySha256Cache.keys().next().value;
        if (oldest === undefined) break;
        agentEntrySha256Cache.delete(oldest);
      }
      return sha256;
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * 为本地非 bytecode 的 `lcode.cjs` 启动注入持久化 V8 `NODE_COMPILE_CACHE`，
 * 显著降低跨工作区首次冷启 CLI 的 JS 解析与编译耗时（实测减少 ~350-450ms）。
 * 调用方已显式配置或禁用 compile cache 时尊重原配置；CLI 启动后会清除注入环境变量不透传给用户工具。
 */
export function buildAgentCompileCacheEnv(
  command: { args?: string[]; env?: Readonly<Record<string, string | undefined>> },
  existingEnv: Readonly<Record<string, string | undefined>>,
  cacheDir: string = getAgentCompileCacheDir(),
): Record<string, string> {
  const entry = command.args?.[0];
  if (!entry || basename(entry) !== "lcode.cjs") return {};
  if (!cacheDir.trim()) return {};
  const mergedEnv = command.env ? { ...existingEnv, ...command.env } : existingEnv;
  if (mergedEnv.NODE_COMPILE_CACHE?.trim() || mergedEnv.NODE_DISABLE_COMPILE_CACHE !== undefined) {
    return {};
  }
  return {
    NODE_COMPILE_CACHE: cacheDir,
    [LCODE_AGENT_COMPILE_CACHE_INJECTED_ENV]: "1",
  };
}
