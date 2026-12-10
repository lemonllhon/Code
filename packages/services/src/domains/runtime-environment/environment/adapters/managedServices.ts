import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { prepareWindowsJobObject, type PreparedWindowsJobObject } from "@lcode/shared/node";
import {
  shouldSpawnInDetachedProcessGroup,
  terminateProcessTreeAndWait,
} from "@lcode/services/process/processTreeTerminator";
import { captureProcessTreeSnapshotAsync } from "#src/foundation/process/processTreeSnapshotAsync.js";
import type { ServiceProcessPort } from "../app/ports.js";
import { createOrphanedServiceTerminator } from "./orphanedServiceTerminator.js";
import { spawnPosixServiceGuardian, type PosixServiceGuardian } from "./posixServiceGuardian.js";
import {
  createServiceOutput,
  managedProcessError,
  probeServiceListener,
  reserveLoopbackPorts,
  withinBudget,
} from "./managedServiceIo.js";

interface ManagedServiceProcessDefinition {
  /** 与 start.ports 位置对应；未指定端口/0 分配真实 loopback ephemeral 候选。 */
  portEnvironment?: readonly string[];
}
export interface ManagedServiceProcessOptions {
  definitions?: Readonly<Record<string, ManagedServiceProcessDefinition>>;
  startupTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** 测试/组合根替换停止策略；只接收本 owner 的原 ChildProcess，不接收裸 PID。 */
  terminateTree?: (child: ChildProcess) => Promise<boolean>;
  /** 测试注入无主代际核验停止；缺省用真实进程表实现（spec §12.1 2026-10-30）。 */
  terminateOrphanedTree?: ServiceProcessPort["terminateOrphanedTree"];
  /** 测试替换原生归属准备；生产在 Windows spawn 前持有 kill-on-close Job。 */
  prepareWindowsJob?: () => Promise<PreparedWindowsJobObject>;
}
type Key = Pick<
  Parameters<ServiceProcessPort["start"]>[0],
  "environmentId" | "serviceId" | "generation"
>;
type Proof = { exitCode?: number };
type StartResult = Awaited<ReturnType<ServiceProcessPort["start"]>>;
type ExitCallback = (exitCode: number) => Promise<void>;
interface Entry {
  key: Key;
  child?: ChildProcess;
  job?: PreparedWindowsJobObject;
  guardian?: PosixServiceGuardian;
  startedAt: number;
  exitedAt?: number;
  close: ReturnType<typeof Promise.withResolvers<Proof>>;
  closed?: Proof;
  proven?: Proof;
  issued: ReturnType<typeof Promise.withResolvers<void>>;
  cancelled: boolean;
  ready: Promise<StartResult>;
  stopping?: Promise<Proof | undefined>;
  notified: Set<ExitCallback>;
  callbacks: Set<ExitCallback>;
  callbackFlights: Map<ExitCallback, Promise<void>>;
  dispose?: () => void;
}
const baseKey = (key: Key) => JSON.stringify([key.environmentId, key.serviceId]);
const fullKey = (key: Key) => JSON.stringify([key.environmentId, key.serviceId, key.generation]);
const alive = (entry: Entry) =>
  Boolean(
    entry.child &&
    !entry.closed &&
    entry.child.exitCode === null &&
    entry.child.signalCode === null,
  );

/**
 * spec §12：argv 属可信定义，ChildProcess 句柄属本 adapter；不采纳持久 PID/URL 作为 ownership。
 * 同 generation 单次 spawn；stdout bind + 全部健康 + child 存活才 ready，stop 等真实 close 与树退出。
 */
export function createManagedServiceProcesses(
  options: ManagedServiceProcessOptions = {},
): ServiceProcessPort & { isAlive(key: Key): boolean; disposeAndWait(): Promise<void> } {
  // 每环境/服务仅保留当前代的句柄或退出墓碑，旧回调持有原 entry，不可覆盖 registry 新代。
  const entries = new Map<string, Entry>();
  const waiting = new Map<string, Set<ExitCallback>>();
  const startupTimeout = options.startupTimeoutMs ?? 30_000;
  const stopTimeout = options.stopTimeoutMs ?? 8_000;
  const terminateOrphanedTree =
    options.terminateOrphanedTree ??
    createOrphanedServiceTerminator({ stopTimeoutMs: stopTimeout });
  let disposing = false;

  function notify(entry: Entry) {
    if (!entry.proven) return;
    for (const callback of entry.callbacks) {
      if (entry.notified.has(callback)) continue;
      entry.notified.add(callback);
      // 回调落盘独立于 close 屏障，stop 不能等待可能再次获取环境锁的业务回调。
      const flight = callback(entry.proven.exitCode ?? 1);
      entry.callbackFlights.set(callback, flight);
      void flight.catch(() => {
        entry.notified.delete(callback);
      });
    }
  }
  async function stopEntry(entry: Entry): Promise<Proof | undefined> {
    entry.cancelled = true;
    if (entry.proven) {
      notify(entry);
      return entry.proven;
    }
    if (entry.stopping) return entry.stopping;
    entry.stopping = (async () => {
      await entry.issued.promise;
      if (!entry.child) {
        entry.job?.close();
        entry.proven = entry.closed ?? {};
        entry.dispose?.();
        notify(entry);
        return entry.proven;
      }
      let treeStopped: boolean;
      try {
        if (entry.job) {
          // 根因：Host/root 和中间层退出后 PPID 链会断；以 OS Job 成员为空证明退出，不能用空快照替代。
          entry.job.terminate();
          const deadline = Date.now() + stopTimeout;
          while (entry.job.activeCount() > 0 && Date.now() < deadline) await delay(20);
          treeStopped = entry.job.activeCount() === 0;
        } else if (entry.guardian) {
          entry.guardian.stop();
          treeStopped = (await withinBudget(entry.guardian.confirmStopped(), stopTimeout)) === true;
        } else
          treeStopped = options.terminateTree
            ? (await withinBudget(options.terminateTree(entry.child), stopTimeout)) === true
            : (
                await terminateProcessTreeAndWait(entry.child, {
                  ownedProcessGroupId: process.platform === "win32" ? undefined : entry.child.pid,
                  ownedProcessStartedAtMs: entry.startedAt,
                  resolveOwnedProcessExitedAtMs: () => entry.exitedAt,
                  forceAfterMs: 1_000,
                  waitAfterForceMs: Math.max(1, stopTimeout - 1_000),
                  windowsCleanupDeadlineAtMs: Date.now() + stopTimeout,
                })
              ).remainingPids.length === 0;
      } catch {
        treeStopped = false;
      }
      // 根因：kill() 成功、remainingPids=[] 或 root exit 都不是原 child 的 stdio close 证明。
      const closed = entry.closed ?? (await withinBudget(entry.close.promise, stopTimeout));
      if (!treeStopped || !closed) return undefined;
      entry.job?.close();
      entry.proven = closed;
      entry.dispose?.();
      notify(entry);
      return closed;
    })().finally(() => {
      entry.stopping = undefined;
    });
    return entry.stopping;
  }

  async function launch(
    entry: Entry,
    params: Parameters<ServiceProcessPort["start"]>[0],
  ): Promise<StartResult> {
    const config = options.definitions?.[params.serviceId];
    const portKeys = config?.portEnvironment ?? [];
    const abort = () => {
      entry.cancelled = true;
      void stopEntry(entry).catch(() => {});
    };
    params.signal?.addEventListener("abort", abort, { once: true });
    let output: ReturnType<typeof createServiceOutput> | undefined;
    entry.dispose = () => {
      params.signal?.removeEventListener("abort", abort);
      output?.clear();
    };
    try {
      if (
        portKeys.some((name) => !/^[A-Z][A-Z0-9_]*$/u.test(name)) ||
        new Set(portKeys).size !== portKeys.length
      )
        throw managedProcessError("configuration-conflict");
      if (params.signal?.aborted || entry.cancelled) throw managedProcessError("cancelled");
      const ports = portKeys.length
        ? await reserveLoopbackPorts(portKeys.length, params.ports)
        : (params.ports ?? []);
      const env: NodeJS.ProcessEnv =
        params.env === undefined ? { ...process.env } : { ...params.env };
      for (let index = 0; index < portKeys.length; index++)
        env[portKeys[index]!] = String(ports[index]);
      // 本项目 server/frontend/proxy 使用同一组变量，默认只监听 loopback，不继承外部 HOST=0.0.0.0。
      if (portKeys.includes("LCODE_SERVER_PORT")) env.LCODE_SERVER_HOST = "localhost";
      if (params.signal?.aborted || entry.cancelled) throw managedProcessError("cancelled");
      const [command, ...argv] = params.argv;
      if (!command || /\.(cmd|bat)$/iu.test(command))
        throw managedProcessError("configuration-conflict");
      output = createServiceOutput(ports);
      if (process.platform === "win32")
        entry.job = await (options.prepareWindowsJob ?? prepareWindowsJobObject)();
      if (params.signal?.aborted || entry.cancelled) throw managedProcessError("cancelled");
      entry.startedAt = Date.now();
      if (process.platform !== "win32")
        entry.guardian = spawnPosixServiceGuardian({
          argv: params.argv,
          cwd: params.cwd,
          env,
          onRootExit() {
            entry.cancelled = true;
            void stopEntry(entry).catch(() => {});
          },
        });
      const child =
        entry.guardian?.child ??
        spawn(command, argv, {
          cwd: params.cwd,
          env,
          shell: false,
          windowsHide: true,
          detached: shouldSpawnInDetachedProcessGroup(),
          stdio: ["ignore", "pipe", "pipe"],
        });
      entry.child = child;
      let spawnFailed = false;
      child.stdout!.on("data", (chunk: Buffer) => output!.consume("stdout", chunk));
      child.stderr!.on("data", (chunk: Buffer) => output!.consume("stderr", chunk));
      child.once("error", () => {
        spawnFailed = true;
      });
      child.once("exit", () => {
        entry.exitedAt = Date.now();
        // 先观察到 root exit 时仍按原树所有权清理后代，不能按退出后的 PID 重新认领。
        void stopEntry(entry).catch(() => {});
      });
      child.once("close", (code, signal) => {
        entry.closed = { exitCode: code ?? (signal ? 128 : 1) };
        entry.close.resolve(entry.closed);
        if (!entry.stopping) void stopEntry(entry).catch(() => {});
      });
      // 句柄先登记、监听先安装，再同步归入 Job；登记失败也由同一 stopEntry 保留清理责任。
      if (entry.job && child.pid) {
        try {
          entry.job.assign(child.pid);
        } catch (error) {
          // 登记失败的 root 不在 Job 内，必须停止原 child，不能让启动失败留下未托管服务。
          child.kill("SIGKILL");
          throw error;
        }
      }
      entry.issued.resolve();
      if (params.signal?.aborted || entry.cancelled) abort();
      const deadline = Date.now() + startupTimeout;
      while (Date.now() < deadline) {
        if (params.signal?.aborted) throw managedProcessError("cancelled");
        if (output.bindFailed()) throw managedProcessError("port-bind-failed");
        if (spawnFailed || !alive(entry)) throw managedProcessError("spawn-failed");
        if (entry.cancelled) throw managedProcessError("cancelled");
        const urls = output.urls();
        if (urls.length && (await Promise.all(urls.map(probeServiceListener))).every(Boolean)) {
          if (alive(entry) && !entry.cancelled && !output.bindFailed()) {
            output.clear();
            // spec §12.1 2026-10-30：健康验证后采样一次进程树身份随收据持久化；
            // 采样失败不构成退出证明；无主维护缺少身份时保持 unknown。
            const snapshot = await captureProcessTreeSnapshotAsync(child, {
              ownedProcessStartedAtMs: entry.startedAt,
              ownedProcessExitedAtMs: entry.exitedAt,
              resolveOwnedProcessExitedAtMs: () => entry.exitedAt,
            }).catch(() => undefined);
            const tree = (snapshot?.identities ?? [])
              .filter((identity) => identity.startTime.length <= 8192)
              .slice(0, 32);
            return { pid: child.pid, urls, tree };
          }
        }
        // 这是有界健康重试，不是靠超时伪造同步/退出事实；到期明确失败并停止原树。
        await delay(25);
      }
      throw managedProcessError("unhealthy");
    } catch (error) {
      if (!entry.child) {
        entry.closed = {};
        entry.close.resolve(entry.closed);
      }
      entry.issued.resolve();
      await stopEntry(entry);
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? String(error.code)
          : "spawn-failed";
      throw managedProcessError(code);
    }
  }

  return {
    isAlive(key) {
      const entry = entries.get(baseKey(key));
      return entry?.key.generation === key.generation && alive(entry) && !entry.cancelled;
    },
    start(params) {
      if (disposing) return Promise.reject(managedProcessError("cancelled"));
      const name = baseKey(params);
      const previous = entries.get(name);
      if (previous) {
        if (previous.key.generation === params.generation) return previous.ready;
        if (!previous.proven || previous.key.generation > params.generation)
          return Promise.reject(managedProcessError("process-unknown"));
      }
      const callbacks = waiting.get(fullKey(params)) ?? new Set<ExitCallback>();
      waiting.delete(fullKey(params));
      const entry: Entry = {
        key: {
          environmentId: params.environmentId,
          serviceId: params.serviceId,
          generation: params.generation,
        },
        startedAt: Date.now(),
        close: Promise.withResolvers<Proof>(),
        issued: Promise.withResolvers<void>(),
        cancelled: false,
        callbacks,
        callbackFlights: new Map(),
        notified: new Set(),
        ready: undefined!,
      };
      entries.set(name, entry);
      entry.ready = launch(entry, params);
      return entry.ready;
    },
    async stop(params) {
      const entry = entries.get(baseKey(params));
      // 持久 PID 只用于诊断；跨 Host、旧代和未知 owner 都不能调用 terminator。
      // 无主代际的核验终止是独立授权路径，见 terminateOrphanedTree（spec §12.1 2026-10-30）。
      if (!entry || entry.key.generation !== params.generation) return undefined;
      return stopEntry(entry);
    },
    terminateOrphanedTree,
    onExit(key, callback) {
      const entry = entries.get(baseKey(key));
      if (entry && entry.key.generation === key.generation) {
        entry.callbacks.add(callback);
        notify(entry);
        return;
      }
      const name = fullKey(key);
      const callbacks = waiting.get(name) ?? new Set<ExitCallback>();
      callbacks.add(callback);
      waiting.set(name, callbacks);
    },
    async disposeAndWait() {
      disposing = true;
      const proofs = await Promise.all([...entries.values()].map(stopEntry));
      // 未确认的原句柄保留供 shutdown 重试；不能清 registry 后把未知残留当已释放。
      if (proofs.some((proof) => !proof)) throw managedProcessError("process-unknown");
      // Host 退出前等待收据/租约结算，不能 close 成功后留下旧 running 快照。
      await Promise.all(
        [...entries.values()].flatMap((entry) => [...entry.callbackFlights.values()]),
      );
      waiting.clear();
    },
  };
}
