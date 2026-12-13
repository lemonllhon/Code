import type { ExecdChildGeneration } from "./execd-child-generation.js";
import type { ExecdRunParams, ExecdRunResponse, ManagedExecdRun } from "./execd-lifecycle.types.js";
import { isExecdOutcome } from "./execd-outcome.js";

export interface ExecdManagedRunHost {
  readonly isUnavailableNow: () => boolean;
  readonly isParking: () => boolean;
  readonly waitForAdmission: (signal?: AbortSignal) => Promise<boolean>;
  readonly ensureGeneration: () => ExecdChildGeneration | undefined;
  readonly nextId: (prefix: string) => string;
  readonly beginDemand: () => void;
  readonly endDemand: () => void;
}

export function startClientManagedRun(
  host: ExecdManagedRunHost,
  params: ExecdRunParams,
): ManagedExecdRun {
  if (host.isUnavailableNow() || params.signal?.aborted) {
    const noop = () => {};
    return {
      id: "closed",
      completion: Promise.resolve(undefined),
      promoteBackground: noop,
      cancel: noop,
      detachAbort: noop,
    };
  }
  if (host.isParking()) {
    let inner: ManagedExecdRun | undefined;
    let cancelled = false;
    let promoted = false;
    let detached = false;
    const deferredId = host.nextId("wait_run");
    const completion = (async () => {
      if (!(await host.waitForAdmission(params.signal)) || cancelled) return undefined;
      inner = dispatchManagedRunNow(host, params);
      if (detached) inner.detachAbort();
      if (promoted) inner.promoteBackground();
      if (cancelled) inner.cancel();
      return await inner.completion;
    })();
    return {
      id: deferredId,
      completion,
      promoteBackground: () => {
        promoted = true;
        inner?.promoteBackground();
      },
      cancel: () => {
        cancelled = true;
        inner?.cancel();
      },
      detachAbort: () => {
        detached = true;
        inner?.detachAbort();
      },
    };
  }
  return dispatchManagedRunNow(host, params);
}

function dispatchManagedRunNow(host: ExecdManagedRunHost, params: ExecdRunParams): ManagedExecdRun {
  const gen = host.ensureGeneration();
  if (!gen || params.signal?.aborted) {
    const noop = () => {};
    return {
      id: "closed",
      completion: Promise.resolve(undefined),
      promoteBackground: noop,
      cancel: noop,
      detachAbort: noop,
    };
  }
  const id = host.nextId("run");
  host.beginDemand();
  let settled = false;
  let abortDetached = false;
  const cancel = () => {
    if (gen.isRunning()) gen.sendFrame({ op: "cancel", target_id: id });
  };
  const promoteBackground = () => {
    if (gen.isRunning()) gen.sendFrame({ op: "promote_background", target_id: id });
  };
  const onAbort = () => {
    if (!abortDetached) cancel();
  };
  const detachAbort = () => {
    if (abortDetached) return;
    abortDetached = true;
    params.signal?.removeEventListener("abort", onAbort);
  };
  const settle = () => {
    if (settled) return;
    settled = true;
    gen.deletePending(id);
    detachAbort();
    host.endDemand();
  };

  const completion = new Promise<ExecdRunResponse | undefined>((resolve) => {
    gen.registerPending(id, {
      cleanup: detachAbort,
      onDisconnect: () => {
        settle();
        resolve({ kind: "outcome_unknown", requestId: id });
      },
      onFrame: (frame) => {
        if (frame.event === "started") params.onStarted?.(frame.pid);
        else if (frame.event === "progress") {
          params.onProgress?.({
            elapsedMs: frame.elapsed_ms,
            pid: frame.pid,
            stdoutBytes: frame.stdout_bytes,
            stderrBytes: frame.stderr_bytes,
            stdoutTail: frame.stdout_tail,
            stderrTail: frame.stderr_tail,
          });
        } else if (frame.event === "completed" && isExecdOutcome(frame.outcome)) {
          settle();
          resolve({ kind: "completed", outcome: frame.outcome });
        } else if (frame.event === "fallback_external") {
          settle();
          resolve({ kind: "fallback_external" });
        } else {
          settle();
          resolve({ kind: "outcome_unknown", requestId: id });
        }
      },
    });
    const sent = gen.sendFrame({
      op: "exec_run",
      id,
      command: params.command,
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.workspaceRoot ? { workspace_root: params.workspaceRoot } : {}),
      ...(params.extraReadRoots && params.extraReadRoots.length > 0
        ? { extra_read_roots: [...params.extraReadRoots] }
        : {}),
      ...(params.env ? { env: params.env } : {}),
      ...(params.stdinB64 ? { stdin_b64: params.stdinB64 } : {}),
      ...(params.timeoutMs !== undefined ? { timeout_ms: params.timeoutMs } : {}),
      ...(params.outputLimit ? { output_limit: params.outputLimit } : {}),
      ...(params.forceExternal ? { force_external: true } : {}),
      ...(params.builtinOnly ? { builtin_only: true } : {}),
      ...(params.killDescendantsOnExit !== undefined
        ? { kill_descendants_on_exit: params.killDescendantsOnExit }
        : {}),
    });
    if (!sent) {
      settle();
      resolve(undefined);
      return;
    }
    if (params.signal?.aborted) onAbort();
    else params.signal?.addEventListener("abort", onAbort, { once: true });
  });
  return { id, completion, promoteBackground, cancel, detachAbort };
}
