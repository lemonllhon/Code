// 阶段 4 原生 Rust Helper v2（lcode-cua-native）能力探测、--broker-stdio 持久化客户端与渐进兼容桥接。
// 缺少组件时保留旧版路径。已配置的 Windows 守卫必须握手成功才允许 Helper 1.0.10 执行动作。
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const EXPECTED_PROTOCOL = "lcode-cua-native/v2";
const DEFAULT_RPC_TIMEOUT_MS = 1_500;
const POINTER_LEASE_TOOLS = new Set(["left_click", "click", "left_click_drag", "drag", "scroll"]);

// 本地互斥和原生拒绝都只表示租约占用。误报让权会清除持有者的覆盖层和观察快照。
function pointerLeaseBusy() {
  return {
    reason: "pointer_lease_busy",
    yieldedToHuman: false,
    dispatched: false,
    result: undefined,
  };
}

function confirmed(result) {
  const status = result?.structuredContent ?? result;
  return (
    result !== undefined &&
    result !== null &&
    !result.isError &&
    status.action_sent !== false &&
    !["not_sent", "possibly_sent"].includes(status.dispatch_status)
  );
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validManifest(report, platform) {
  return (
    isRecord(report) &&
    report.name === "lcode-cua-native" &&
    report.protocol === EXPECTED_PROTOCOL &&
    report.version === "0.1.0" &&
    report.offlineReady === true &&
    report.ramOnlyReplay === true &&
    Array.isArray(report.features) &&
    report.features.includes("pointerLease") &&
    report.features.includes("humanYield") &&
    (platform !== "win32" || report.features.includes("liveHumanYield"))
  );
}

function nativeEnv() {
  // 原生进程只需要系统目录，不继承上层 Broker 的能力令牌、覆盖层管道或项目环境。
  return process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
}

export async function probeNativeCuaHelperV2(options = {}) {
  const binaryPath = typeof options.binaryPath === "string" ? options.binaryPath.trim() : "";
  if (!binaryPath || !existsSync(binaryPath)) {
    return {
      available: false,
      protocol: null,
      version: null,
      features: [],
      fallbackToLegacyHelper: true,
      reason: "binary_missing",
    };
  }
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.max(500, Math.min(10_000, Math.round(options.timeoutMs)))
      : 3_000;
  try {
    const { stdout } = await execFileAsync(binaryPath, ["--self-check"], {
      env: nativeEnv(),
      timeout: timeoutMs,
      windowsHide: true,
    });
    const parsed = JSON.parse(String(stdout).trim());
    if (!validManifest(parsed, process.platform)) {
      return {
        available: false,
        protocol: typeof parsed?.protocol === "string" ? parsed.protocol : null,
        version: typeof parsed?.version === "string" ? parsed.version : null,
        features: [],
        fallbackToLegacyHelper: true,
        reason: "incompatible_manifest",
      };
    }
    const features = parsed.features.filter((f) => typeof f === "string" && f.trim().length > 0);
    return {
      available: true,
      protocol: EXPECTED_PROTOCOL,
      version: parsed.version,
      features,
      fallbackToLegacyHelper: false,
    };
  } catch {
    return {
      available: false,
      protocol: null,
      version: null,
      features: [],
      fallbackToLegacyHelper: true,
      reason: "self_check_failed",
    };
  }
}

export function createNativeCuaHelperV2Client(options = {}) {
  const binaryPath = typeof options.binaryPath === "string" ? options.binaryPath.trim() : "";
  const defaultTimeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.max(200, Math.min(10_000, Math.round(options.timeoutMs)))
      : DEFAULT_RPC_TIMEOUT_MS;
  const platform = options.platform ?? process.platform;
  const configured = Boolean(binaryPath && existsSync(binaryPath));

  let child = null;
  let verifiedProcess = null;
  let disposed = false;
  let nextId = 1;
  let nextLeaseId = 1;
  let activeLease = null;
  const pending = new Map();

  function failAllPending(reason) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  }

  function detach(proc, error) {
    if (!proc || proc !== child) return;
    child = null;
    verifiedProcess = null;
    activeLease?.controller.abort(error);
    failAllPending(error.message);
  }

  function terminate(error) {
    const proc = child;
    if (!proc) return;
    detach(proc, error);
    proc.stdin?.end();
    proc.kill();
  }

  function ensureProcess() {
    if (disposed || !configured) return null;
    if (child && !child.killed && child.exitCode === null) return child;
    if (child) detach(child, new Error("native_v2_process_exited"));
    let stdoutBuf = "";
    const spawned = (options.spawnProcess ?? spawn)(binaryPath, ["--broker-stdio"], {
      env: nativeEnv(),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    child = spawned;
    spawned.unref?.();
    spawned.stdout?.setEncoding("utf8");
    spawned.stdout?.on("data", (chunk) => {
      if (spawned !== child) return;
      stdoutBuf += chunk;
      let idx = stdoutBuf.indexOf("\n");
      while (idx >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (line) {
          let msg = null;
          try {
            msg = JSON.parse(line);
          } catch (_malformedLine) {
            // 忽略非 JSON 噪声行，未完成请求仍受超时兜底保护。
            void _malformedLine;
          }
          // 同一条 stdio 同时承载异步让权和 RPC 回执，旧进程或上一个动作不能打断新动作。
          if (msg?.event === "human_input" && activeLease && msg.leaseId === activeLease.id) {
            activeLease.yielded = true;
            activeLease.controller.abort(new Error("paused_by_user"));
          }
          const entry = msg ? pending.get(msg.id) : undefined;
          if (entry) {
            pending.delete(msg.id);
            clearTimeout(entry.timer);
            if (msg.ok) entry.resolve(msg.result);
            else entry.reject(new Error(String(msg.error ?? "native_v2_error")));
          }
        }
        idx = stdoutBuf.indexOf("\n");
      }
    });
    const onGone = () => detach(spawned, new Error("native_v2_process_exited"));
    const onPipeLost = () => {
      if (child === spawned) terminate(new Error("native_v2_pipe_closed"));
    };
    spawned.stdin?.on("error", onPipeLost);
    spawned.stdout?.on("error", onPipeLost);
    spawned.stdout?.once("end", onPipeLost);
    spawned.once("error", onGone);
    spawned.once("exit", onGone);
    return spawned;
  }

  async function call(method, params = {}, timeoutMs = defaultTimeoutMs) {
    const proc = ensureProcess();
    if (!proc || !proc.stdin?.writable) {
      throw new Error("native_v2_unavailable");
    }
    const id = nextId;
    nextId += 1;
    const frame = `${JSON.stringify({ id, method, params })}\n`;
    return await new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`native_v2_timeout:${method}`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      proc.stdin.write(frame, (writeErr) => {
        if (writeErr) {
          pending.delete(id);
          clearTimeout(timer);
          rejectPromise(writeErr);
        }
      });
    });
  }

  async function beginPointerLease(leaseId = nextLeaseId++) {
    if (disposed || !configured || platform !== "win32") return null;
    const proc = ensureProcess();
    if (!proc) throw new Error("native_v2_unavailable");
    // 打包自检不能替代正在使用的进程握手；旧进程退出后新进程也要重新声明能力。
    if (verifiedProcess !== proc) {
      const report = await call("broker_info");
      if (child !== proc) throw new Error("native_v2_process_exited");
      if (!validManifest(report, platform)) throw new Error("incompatible_manifest");
      verifiedProcess = proc;
    }
    const result = await call("begin_pointer_lease", { leaseId });
    if (
      result?.leaseId !== leaseId ||
      typeof result.yieldedToHuman !== "boolean" ||
      !Number.isInteger(result.originBefore?.x) ||
      !Number.isInteger(result.originBefore?.y)
    ) {
      throw new Error("invalid_pointer_lease");
    }
    return result;
  }

  async function endPointerLease(params) {
    if (disposed || !child || !Number.isSafeInteger(params?.leaseId)) return null;
    return call("end_pointer_lease", params);
  }

  function shouldGuardTool(toolName, args) {
    return (
      configured &&
      !disposed &&
      platform === "win32" &&
      POINTER_LEASE_TOOLS.has(toolName) &&
      args?.strategy !== "a11y"
    );
  }

  return {
    get available() {
      return configured && !disposed;
    },
    shouldGuardTool,
    call,
    beginPointerLease,
    endPointerLease,
    async guardPointerAction(toolName, args, expectedPoint, runAction, { signal } = {}) {
      signal?.throwIfAborted();
      if (disposed) throw new Error("native_v2_disposed");
      if (!shouldGuardTool(toolName, args)) {
        return { yieldedToHuman: false, dispatched: true, result: await runAction(signal) };
      }
      // 从申请开始就互斥，避免两个并发命令互相覆盖归位快照。缺少二进制可走旧路径，
      // 但明确暂停、握手失败或租约超时后不得再绕过守卫补发。
      if (activeLease) return pointerLeaseBusy();
      const lease = { id: nextLeaseId++, controller: new AbortController(), yielded: false };
      activeLease = lease;
      const actionSignal = signal
        ? AbortSignal.any([signal, lease.controller.signal])
        : lease.controller.signal;
      let dispatched = false;
      let result;
      try {
        let start;
        const stopSetup = () => terminate(new Error("native_v2_setup_aborted"));
        try {
          signal?.addEventListener("abort", stopSetup, { once: true });
          start = await beginPointerLease(lease.id);
        } catch (error) {
          signal?.throwIfAborted();
          if (error.message === "pointer_lease_busy") return pointerLeaseBusy();
          if (error.message === "paused_by_user") {
            return { yieldedToHuman: true, dispatched, result: undefined };
          }
          terminate(error);
          throw error;
        } finally {
          signal?.removeEventListener("abort", stopSetup);
        }
        if (start.yieldedToHuman) return { yieldedToHuman: true, dispatched, result: undefined };
        try {
          actionSignal.throwIfAborted();
          dispatched = true;
          result = await runAction(actionSignal);
          actionSignal.throwIfAborted();
        } catch (error) {
          if (!lease.yielded) throw error;
        } finally {
          if (child && !disposed) {
            try {
              const end = await endPointerLease({
                leaseId: lease.id,
                restore: !actionSignal.aborted && confirmed(result),
                ...(expectedPoint?.length === 2 && expectedPoint.every(Number.isFinite)
                  ? {
                      expectedTarget: {
                        x: Math.round(expectedPoint[0]),
                        y: Math.round(expectedPoint[1]),
                      },
                    }
                  : {}),
              });
              lease.yielded ||= end?.yieldedToHuman === true;
            } catch (error) {
              // 销毁可能仍有活动租约的旧进程。归位失败不触发第二次点击。
              terminate(error);
            }
          }
        }
        return {
          yieldedToHuman: lease.yielded,
          dispatched,
          result: lease.yielded ? undefined : result,
        };
      } finally {
        activeLease = null;
      }
    },
    async dispose() {
      disposed = true;
      terminate(new Error("native_v2_disposed"));
    },
  };
}
