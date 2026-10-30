import type { ripgrep } from "ripgrep";

/** 自包含函数同时用于开发态绝对模块入口和生产独立 bundle；不得引用闭包变量。 */
export async function executeRipgrepWorker(
  engine: typeof ripgrep,
  data: {
    args: string[];
    preopens: Record<string, string>;
    maxOutputBytes: number;
    maxStderrBytes: number;
  },
  port: { postMessage(value: unknown): void },
): Promise<void> {
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  let bytes = 0,
    errorBytes = 0,
    progressBytes = 0,
    limited = false;
  const limitError = new Error("Search output budget reached");
  try {
    const result = await engine(data.args, {
      env: {},
      nodeWasi: false,
      preopens: data.preopens,
      returnOnExit: true,
      stdout: {
        write(chunk: Uint8Array) {
          if (limited) throw limitError;
          const remaining = data.maxOutputBytes - bytes;
          const kept = Buffer.from(chunk.subarray(0, Math.max(0, remaining)));
          if (kept.length) stdout.push(kept);
          bytes += kept.length;
          if (bytes - progressBytes >= 64 * 1024) {
            port.postMessage({
              type: "progress",
              // 增量切片必须拥有自己的 backing buffer，避免把累计结果随每条消息反复克隆。
              stdout: Buffer.from(Buffer.concat(stdout).subarray(progressBytes)),
            });
            progressBytes = bytes;
          }
          if (chunk.length > remaining) {
            limited = true;
            throw limitError;
          }
        },
      },
      stderr: {
        write(chunk: Uint8Array) {
          const kept = Buffer.from(
            chunk.subarray(0, Math.max(0, data.maxStderrBytes - errorBytes)),
          );
          if (kept.length) stderr.push(kept);
          errorBytes += kept.length;
        },
      },
    });
    const buffer = Buffer.concat(stdout);
    port.postMessage({
      type: "result",
      result: {
        code: limited ? 0 : result.code,
        stdout: limited
          ? buffer.subarray(0, Math.max(0, buffer.lastIndexOf(10) + 1)).toString("utf8")
          : buffer.toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
        ...(limited ? { incompleteReason: "output_limit" } : {}),
      },
    });
  } catch (error) {
    if (limited) {
      const buffer = Buffer.concat(stdout);
      port.postMessage({
        type: "result",
        result: {
          code: 0,
          stdout: buffer.subarray(0, Math.max(0, buffer.lastIndexOf(10) + 1)).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
          incompleteReason: "output_limit",
        },
      });
    } else {
      const cause = error as { name?: string; message?: string; code?: string };
      port.postMessage({
        type: "error",
        error: {
          name: cause.name ?? "Error",
          message: cause.message ?? "Search worker failed",
          code: cause.code,
        },
      });
    }
  }
}
