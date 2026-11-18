const stages = new Set([
  "prepare",
  "spawn",
  "initialize",
  "session_resume",
  "session_new",
  "model_config",
  "model_select",
  "mcp_tools",
]);
const ownedDiagnostics = new WeakMap();
export function readAgyStartupDiagnostic(error) {
  return error instanceof Error ? ownedDiagnostics.get(error) : undefined;
}

function diagnostic(proc, stage, started, budgetMs, code) {
  const child = proc.child;
  return {
    code,
    stage,
    elapsedMs: Math.max(0, Math.round(performance.now() - started)),
    budgetMs,
    process:
      proc.dead || (child && (child.exitCode !== null || child.signalCode !== null))
        ? "exited"
        : child?.pid
          ? "started"
          : "pending",
    stderr: proc.stderrTail?.trim() ? "present" : "empty",
  };
}

function failure(proc, stage, started, budgetMs, code) {
  const detail = diagnostic(proc, stage, started, budgetMs, code);
  const message =
    `${code}: stage=${detail.stage} elapsedMs=${detail.elapsedMs} ` +
    `budgetMs=${detail.budgetMs} process=${detail.process} stderr=${detail.stderr}. ` +
    "Check supplier proxy/network and whether the agy CLI can run. This does not indicate expired credentials.";
  const error = Object.assign(new Error(message), {
    code,
    statusCode: code === "OAUTH_AGY_ACP_START_TIMEOUT" ? 504 : 502,
    diagnostic: detail,
  });
  ownedDiagnostics.set(error, Object.freeze(detail));
  return error;
}

/** Proc 独占阶段；只公开固定诊断，不把 CLI stderr 或退出 cause 当成模型错误。 */
export async function runAgyStartup(
  proc,
  step,
  { budgetMs = 60_000, signal, onLate = () => proc.stop() } = {},
) {
  const started = performance.now();
  let stage = "prepare",
    rejected,
    failed = false,
    active = true,
    timer,
    abort;
  const check = (error) => {
    if (failed) throw rejected;
    if (!active) return;
    signal?.throwIfAborted();
    // RPC 原有的较短超时是真实超时，不能再包装为「模型不可用」或查询账号资格。
    if (error?.acpRequestTimedOut === true) {
      failed = true;
      rejected = failure(proc, stage, started, budgetMs, "OAUTH_AGY_ACP_START_TIMEOUT");
      throw rejected;
    }
    if (proc.dead) {
      failed = true;
      rejected = failure(proc, stage, started, budgetMs, "OAUTH_AGY_ACP_PROCESS_EXITED");
      throw rejected;
    }
  };
  proc.startup = {
    check,
    enter(next) {
      check();
      if (!active) return;
      if (!stages.has(next)) throw new Error("Invalid ACP startup stage");
      stage = next;
    },
  };
  signal?.throwIfAborted();
  const interrupted = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      failed = true;
      rejected = failure(proc, stage, started, budgetMs, "OAUTH_AGY_ACP_START_TIMEOUT");
      reject(rejected);
    }, budgetMs);
    abort = () => {
      failed = true;
      rejected = signal.reason;
      reject(rejected);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
  const pending = Promise.resolve().then(() => {
    proc.startup.enter("prepare");
    return step();
  });
  // 超时后异步准备仍可能返回；阶段门禁禁止迟到 spawn，并清理其临时目录。
  const settled = () => {
    if (failed)
      Promise.resolve()
        .then(onLate)
        .catch(() => {});
  };
  pending.then(settled, settled);
  try {
    await Promise.race([pending, interrupted]);
  } catch (error) {
    failed = true;
    rejected = signal?.aborted
      ? signal.reason
      : proc.dead && !readAgyStartupDiagnostic(error)
        ? failure(proc, stage, started, budgetMs, "OAUTH_AGY_ACP_PROCESS_EXITED")
        : error;
    throw rejected;
  } finally {
    active = false;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
