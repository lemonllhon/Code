import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  captureExitedRootDescendantsSnapshotAsync,
  filterCurrentProcessIdentitiesAsync,
} from "#src/process/processTreeSnapshotAsync.js";
import { readWindowsProcessListAsync } from "#src/process/windowsProcessListAsync.js";
import { defaultWindowsTaskkillRunner } from "#src/process/windowsTaskkillRunner.js";
import type { ProcessIdentity } from "#src/process/processTreeTypes.js";
import type { ServiceProcessPort } from "../app/ports.js";

export type OrphanedSurvivorCheck =
  | { kind: "available"; survivors: ProcessIdentity[] }
  | { kind: "unavailable" };

export interface OrphanedServiceTerminatorOptions {
  stopTimeoutMs?: number;
  /** 测试注入平台与终止操作，避免 POSIX 测试对固定 PID 发送真实信号。 */
  platform?: NodeJS.Platform;
  killIdentity?: (identity: ProcessIdentity) => Promise<void>;
  /** 测试注入；默认 win32 CIM 全表匹配，POSIX ps 过滤 + 自身进程哨兵。 */
  verifyIdentities?: (identities: readonly ProcessIdentity[]) => Promise<OrphanedSurvivorCheck>;
  /** 测试注入；默认 win32 CIM 按 root 生命周期窗口收集已退出 root 的后代。 */
  captureExitedRootDescendants?: (
    rootPid: number,
    startedAtMs: number,
  ) => Promise<OrphanedSurvivorCheck>;
  /** 测试注入；默认查询当前进程表判断 root 是否仍存在（present/absent/unavailable）。 */
  isRootPresent?: (
    rootPid: number,
  ) => Promise<{ kind: "present" } | { kind: "absent" } | { kind: "unavailable" }>;
}

const execFileAsync = promisify(execFile);
const verificationUnavailable = {
  settled: false,
  reason: "process-unknown: process table verification is unavailable",
} as const;

/**
 * spec §12.1 2026-10-30：无主代际核验停止的进程机制。
 * 只终止与收据持久身份 (pid,startTime[,pgid]) 完全匹配的进程；legacy 收据退化为
 * root 已死后的生命周期窗口 PPID 链后代。进程表查询失败或终止未确认一律 fail-closed，
 * 绝不把查询失败当退出，也不把裸 PID 当授权。
 */
export function createOrphanedServiceTerminator(
  options: OrphanedServiceTerminatorOptions = {},
): NonNullable<ServiceProcessPort["terminateOrphanedTree"]> {
  const stopTimeoutMs = options.stopTimeoutMs ?? 8_000;
  const platform = options.platform ?? process.platform;

  const verifyIdentities =
    options.verifyIdentities ??
    (async (identities: readonly ProcessIdentity[]): Promise<OrphanedSurvivorCheck> => {
      if (platform === "win32") {
        const list = await readWindowsProcessListAsync({});
        // 真实系统进程表不可能为空；空表说明 CIM 查询失败，按不可用处理。
        if (list.length === 0) return { kind: "unavailable" };
        const currentByPid = new Map(list.map((identity) => [identity.pid, identity]));
        return {
          kind: "available",
          survivors: identities.filter((identity) => {
            const current = currentByPid.get(identity.pid);
            return (
              current?.startTime === identity.startTime &&
              (identity.processGroupId === undefined ||
                current.processGroupId === identity.processGroupId)
            );
          }),
        };
      }
      const survivors = await filterCurrentProcessIdentitiesAsync(identities, {});
      if (survivors.length > 0) return { kind: "available", survivors };
      // POSIX ps 失败同样返回空集；先确认 ps 能观察自身进程，再信任空集为「已全部退出」。
      const probe = await execFileAsync("ps", ["-p", String(process.pid), "-o", "pid="], {
        encoding: "utf8",
        timeout: 1_000,
      }).catch(() => undefined);
      if (!probe?.stdout.trim().split(/\s+/u).includes(String(process.pid)))
        return { kind: "unavailable" };
      return { kind: "available", survivors: [] };
    });

  const isRootPresent =
    options.isRootPresent ??
    (async (rootPid: number) => {
      if (platform !== "win32") return { kind: "unavailable" } as const;
      const list = await readWindowsProcessListAsync({});
      if (list.length === 0) return { kind: "unavailable" } as const;
      return list.some((identity) => identity.pid === rootPid)
        ? ({ kind: "present" } as const)
        : ({ kind: "absent" } as const);
    });

  const captureExitedRootDescendants =
    options.captureExitedRootDescendants ??
    (async (rootPid: number, startedAtMs: number): Promise<OrphanedSurvivorCheck> => {
      const exitedAtMs = Date.now();
      if (!Number.isFinite(startedAtMs) || startedAtMs > exitedAtMs) return { kind: "unavailable" };
      const list = await readWindowsProcessListAsync({});
      // 根因：旧 snapshot 的 undefined 同时表示「无后代」和「CIM 查询失败」。
      // 先确认进程表可用且 root 仍缺失，再用同一份表收集；只有成功的空集才是退出证明。
      if (list.length === 0 || list.some((identity) => identity.pid === rootPid))
        return { kind: "unavailable" };
      const snapshot = await captureExitedRootDescendantsSnapshotAsync(
        rootPid,
        { ownedProcessStartedAtMs: startedAtMs, ownedProcessExitedAtMs: exitedAtMs },
        list,
      );
      return { kind: "available", survivors: [...(snapshot?.identities ?? [])] };
    });

  const killIdentity =
    options.killIdentity ??
    (async (identity: ProcessIdentity): Promise<void> => {
      if (platform === "win32") {
        await defaultWindowsTaskkillRunner({ force: true, pid: identity.pid, timeoutMs: 2_000 });
        return;
      }
      // 仅组长身份附加组信号；普通成员只杀自身，避免波及宿主进程组。
      if (identity.processGroupId && identity.processGroupId === identity.pid) {
        try {
          process.kill(-identity.processGroupId, "SIGKILL");
        } catch {
          /* ESRCH：进程组已退出。 */
        }
      }
      try {
        process.kill(identity.pid, "SIGKILL");
      } catch {
        /* ESRCH：成员已退出。 */
      }
    });

  return async function terminateOrphanedTree(params) {
    const { receipt } = params;
    const persisted = (receipt.tree ?? []) as readonly ProcessIdentity[];
    const startedAtMs = Date.parse(receipt.startedAt);
    const useLegacy = persisted.length === 0;
    if (useLegacy && (!receipt.pid || !Number.isFinite(startedAtMs)))
      return {
        settled: false,
        reason: "process-unknown: no verifiable process identity is persisted",
      };

    let targets: ProcessIdentity[];
    if (useLegacy) {
      // POSIX 孤儿会被重挂到 init，PPID 链不可追溯；legacy 窗口核验仅支持 Windows。
      if (platform !== "win32")
        return {
          settled: false,
          reason: "process-unknown: legacy orphaned tree requires Windows process observation",
        };
      const presence = await isRootPresent(receipt.pid!);
      if (presence.kind === "unavailable")
        return {
          settled: false,
          reason: "process-unknown: process table verification is unavailable",
        };
      // root 仍在进程表但没有可核对的持久身份：可能是复用 PID，不能认领也不能终止。
      if (presence.kind === "present")
        return {
          settled: false,
          reason: "process-unknown: recorded root exists without a verifiable identity",
        };
      const descendants = await captureExitedRootDescendants(receipt.pid!, startedAtMs);
      if (descendants.kind === "unavailable") return verificationUnavailable;
      targets = descendants.survivors;
    } else {
      const check = await verifyIdentities(persisted);
      if (check.kind === "unavailable")
        return {
          settled: false,
          reason: "process-unknown: process table verification is unavailable",
        };
      targets = [...check.survivors];
      // root 已死时沿生命周期窗口收口快照后新 spawn 的后代；root 仍在表（可能是
      // 复用 PID）时不做 PPID 链认领，存活成员由 taskkill /T 覆盖其后代。
      const rootPid = receipt.pid;
      if (rootPid && platform === "win32") {
        const presence = await isRootPresent(rootPid);
        if (presence.kind === "unavailable") return verificationUnavailable;
        if (presence.kind === "absent") {
          const stragglers = await captureExitedRootDescendants(rootPid, startedAtMs);
          if (stragglers.kind === "unavailable") return verificationUnavailable;
          const known = new Set(targets.map((identity) => identity.pid));
          targets.push(...stragglers.survivors.filter((identity) => !known.has(identity.pid)));
        }
      }
    }

    const deadline = Date.now() + stopTimeoutMs;
    while (true) {
      if (targets.length === 0) return { settled: true };
      for (const identity of targets) {
        // 根因：初次核验后仍会等待后代查询及前一个 taskkill，PID 可能已被复用。
        // 每次终止前复核完整身份，查询失败保持阻塞，身份已消失则不向旧 PID 发信号。
        const current = await verifyIdentities([identity]);
        if (current.kind === "unavailable") return verificationUnavailable;
        if (current.survivors.length > 0) await killIdentity(identity);
      }
      const check = await verifyIdentities(targets);
      if (check.kind === "unavailable")
        return {
          settled: false,
          remainingPids: targets.map((identity) => identity.pid),
          reason: "process-unknown: process table verification is unavailable",
        };
      targets = check.survivors;
      if (targets.length === 0) return { settled: true };
      if (Date.now() >= deadline)
        return { settled: false, remainingPids: targets.map((identity) => identity.pid) };
      await delay(250);
    }
  };
}
