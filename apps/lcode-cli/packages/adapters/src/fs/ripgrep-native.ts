import { spawn } from "node:child_process";
import { resolveTrustedRipgrepBinaryPath } from "./ripgrep-binary-resolver.js";
import {
  SEARCH_STDOUT_BYTES,
  SEARCH_STDERR_BYTES,
  completeSearchLines,
  searchAbortError,
  type SearchProcessResult,
  type SearchIncompleteReason,
} from "./search-bounds.js";

/** 只使用原 Host/SEA 注入或 LCode 自身受信安装目录内的绝对资源路径；不经 Shell 或项目 PATH 解析。 */
export async function runNativeRipgrep(
  args: readonly string[],
  cwd: string,
  options: { signal?: AbortSignal; timeoutMs: number },
): Promise<SearchProcessResult | undefined> {
  const binary = resolveTrustedRipgrepBinaryPath();
  if (!binary) return undefined;
  if (options.signal?.aborted) throw searchAbortError();
  return await new Promise((resolve, reject) => {
    const child = spawn(binary, ["--threads", "2", ...args], {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output: Buffer[] = [],
      errors: Buffer[] = [];
    let bytes = 0,
      errorBytes = 0,
      incompleteReason: SearchIncompleteReason | undefined,
      cancelled = false;
    const stop = (reason: SearchIncompleteReason) => {
      incompleteReason ??= reason;
      child.kill("SIGKILL");
    };
    const abort = () => {
      cancelled = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("timeout"), options.timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.on("data", (chunk: Buffer) => {
      const kept = chunk.subarray(0, Math.max(0, SEARCH_STDOUT_BYTES - bytes));
      if (kept.length) output.push(kept);
      bytes += kept.length;
      if (kept.length < chunk.length) stop("output_limit");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const kept = chunk.subarray(0, Math.max(0, SEARCH_STDERR_BYTES - errorBytes));
      if (kept.length) errors.push(kept);
      errorBytes += kept.length;
    });
    child.once("error", () => {
      cleanup();
      if (cancelled) reject(searchAbortError());
      else resolve(undefined);
    });
    child.once("close", (code, signal) => {
      cleanup();
      if (cancelled) {
        reject(searchAbortError());
        return;
      }
      if (!incompleteReason && (signal || code === null)) {
        reject(new Error("ripgrep terminated before reporting a search status"));
        return;
      }
      const buffer = Buffer.concat(output);
      resolve({
        code: incompleteReason ? 0 : (code ?? 2),
        stdout: incompleteReason ? completeSearchLines(buffer) : buffer.toString("utf8"),
        stderr: Buffer.concat(errors).toString("utf8"),
        ...(incompleteReason ? { incompleteReason } : {}),
      });
    });
  });
}
