import type { LspSettingsSnapshot } from "@lcode/shared";
import { readConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";
import type { prepareCargo } from "./lspCargo.js";
import { prepareMaven } from "./lspMaven.js";
import {
  checkDependencyProjects,
  scanDependencyProjects,
  type DependencyProjectSnapshot,
  type DependencyTarget,
} from "./lspDependencyRunner.js";
import { pathKey } from "./lspSettingsHelpers.js";

export function autoFetch(document: Record<string, unknown>) {
  return document.lspAutoFetchDependencies === true;
}

type PendingRecheck = {
  target: DependencyTarget;
  retry: boolean;
  startedAt: number;
};

type Job = {
  phase: "scanning" | "running" | "settled";
  admittedAt: number;
  status?: LspSettingsSnapshot["dependencyStatus"];
  controller: AbortController;
  revision: string;
  path: string;
  root: string;
  /** 扫描期与检查/拉取期统一合并挂起的复核请求，避免并发重叠扫描丢弃新建 Cargo.lock。 */
  pendingRecheck?: PendingRecheck;
};

export function createLspDependencies(
  prepare: typeof prepareCargo,
  onStatusChange?: () => void,
  onReloadPublished?: (path: string, doc: Record<string, unknown> | undefined) => void,
  prepareMavenFn: typeof prepareMaven = prepareMaven,
) {
  const jobs = new Map<string, Job>();
  // 1:1 反向索引：(configPathKey, workspaceKey) -> jobId；目录联接改向时自动驱逐旧根别名，防止错伤无关就绪项目。
  const aliasToJobId = new Map<string, string>();
  const activeScans = new Set<Promise<unknown>>();
  let tail = Promise.resolve();
  let disposed = false;
  // 合并复核时仍是同一个 Job，不能只凭对象身份判断迟到的激活错误是否还能使它失效。
  let admissionSeq = 0;

  // 单调递增取消水位线：覆盖全局/配置级/单根取消，用于拦截 activate 与 updateLspSettings 中 await 后的迟到调度。
  let cancelSeq = 0;
  let globalCanceledAt = 0;
  const pathCanceledAt = new Map<string, number>();
  const rootCanceledAt = new Map<string, number>();

  const key = (path: string, root: string) => JSON.stringify([pathKey(path), pathKey(root)]);
  const aliasKey = (path: string, workspaceKey: string) =>
    JSON.stringify([pathKey(path), workspaceKey]);

  function isSeqValid(startedAt: number, path: string, root?: string): boolean {
    if (disposed || globalCanceledAt > startedAt) return false;
    if ((pathCanceledAt.get(pathKey(path)) ?? 0) > startedAt) return false;
    if (root !== undefined && (rootCanceledAt.get(key(path, root)) ?? 0) > startedAt) return false;
    return true;
  }

  function bindAliases(path: string, root: string, workspaceKeys: readonly string[]) {
    const id = key(path, root);
    for (const wk of workspaceKeys) aliasToJobId.set(aliasKey(path, wk), id);
  }

  function deleteJob(id: string, job: Job) {
    if (jobs.get(id) !== job) return false;
    jobs.delete(id);
    return true;
  }

  function cancel(path?: string, root?: string) {
    const seq = ++cancelSeq;
    if (!path && !root) globalCanceledAt = seq;
    else if (path && !root) pathCanceledAt.set(pathKey(path), seq);
    else if (path && root) rootCanceledAt.set(key(path, root), seq);
    const pKey = path ? pathKey(path) : undefined;
    const rKey = root ? pathKey(root) : undefined;
    for (const [id, job] of jobs) {
      if ((pKey && pathKey(job.path) !== pKey) || (rKey && pathKey(job.root) !== rKey)) continue;
      jobs.delete(id);
      job.controller.abort();
      if (job.status) onStatusChange?.();
    }
  }

  function failJob(job: Job) {
    if (jobs.get(key(job.path, job.root)) !== job) return;
    if (job.phase === "settled" && job.status === "failed") return;
    // 首次读配置失败时旧锁检查可能仍在运行。保留可重试记录，但撤销旧轮次的写回资格。
    job.phase = "settled";
    job.status = "failed";
    job.revision = "";
    job.pendingRecheck = undefined;
    job.controller.abort();
    onStatusChange?.();
  }

  function enqueueRun(
    id: string,
    job: Job,
    initialTarget: DependencyTarget,
    initialProjects: DependencyProjectSnapshot[],
    initialIncomplete: boolean,
    initialSeq: number,
  ) {
    tail = tail.then(async () => {
      if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      let activeSeq = initialSeq;
      const ok =
        initialProjects.length > 0 &&
        (await checkDependencyProjects(
          initialTarget,
          job,
          initialProjects,
          prepare,
          prepareMavenFn,
          onStatusChange,
          onReloadPublished,
        ).catch(() => false));
      if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      let finalOk = ok && !initialIncomplete;

      while (job.pendingRecheck && !disposed) {
        const next = job.pendingRecheck;
        job.pendingRecheck = undefined;
        activeSeq = Math.max(activeSeq, next.startedAt);
        if (!isSeqValid(activeSeq, job.path, job.root)) return;
        let scan;
        let eligible;
        try {
          eligible = await next.target.allowed(await readConfigDocument(job.path));
          if (job.controller.signal.aborted || jobs.get(id) !== job) return;
          if (!eligible) {
            // 等待资格时可能又受理了激活；旧否决只对本轮有效，下一轮必须重新核验。
            if (job.pendingRecheck) continue;
            if (deleteJob(id, job)) onStatusChange?.();
            return;
          }
          bindAliases(job.path, job.root, next.target.workspaceKeys);
          scan = await scanDependencyProjects(job.root, eligible, job.controller.signal);
        } catch {
          if (job.controller.signal.aborted || jobs.get(id) !== job) return;
          // 复查等待期间可能又受理了新激活。直接退出会把它留在已结算的任务里；
          // 清掉旧结果后回到循环，仅有新请求时才复查，否则按失败结算。
          finalOk = false;
          job.revision = "";
          continue;
        }
        if (job.controller.signal.aborted || jobs.get(id) !== job) return;
        if (job.pendingRecheck) continue;
        const { projects, incomplete } = scan;
        if (!projects.length && !incomplete) {
          if (deleteJob(id, job)) onStatusChange?.();
          return;
        }
        const revision = incomplete ? "" : JSON.stringify([eligible, projects]);
        if (!next.retry && !incomplete && job.revision === revision) continue;
        job.revision = revision;
        job.status = "checking";
        onStatusChange?.();
        const recheckOk =
          projects.length > 0 &&
          (await checkDependencyProjects(
            next.target,
            job,
            projects,
            prepare,
            prepareMavenFn,
            onStatusChange,
            onReloadPublished,
          ).catch(() => false));
        if (job.controller.signal.aborted || jobs.get(id) !== job) return;
        finalOk = recheckOk && !incomplete;
      }

      if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      job.phase = "settled";
      job.status = finalOk ? "ready" : "failed";
      onStatusChange?.();
    });
  }

  async function schedule(
    target: DependencyTarget,
    retry: boolean,
    startedAt: number,
  ): Promise<boolean> {
    const { path, root } = target;
    if (!isSeqValid(startedAt, path, root)) return false;
    const id = key(path, root);
    const existing = jobs.get(id);
    if (retry && existing?.status !== "failed") return false;
    if (existing && (existing.phase === "scanning" || existing.phase === "running")) {
      // 根因：此前仅在 checking/fetching 合并 pendingTarget，扫描期重叠调度会共享占位并静默丢弃新 Cargo.lock。
      // 修复依据：扫描期与运行期统一合并到单一状态机槽位的 pendingRecheck，禁止启动并行扫描。
      existing.admittedAt = ++admissionSeq;
      existing.pendingRecheck = {
        target,
        retry: retry || Boolean(existing.pendingRecheck?.retry),
        startedAt: Math.max(startedAt, existing.pendingRecheck?.startedAt ?? 0),
      };
      return true;
    }

    const job: Job = {
      path,
      root,
      phase: "scanning",
      admittedAt: ++admissionSeq,
      status: existing?.status,
      revision: existing?.revision ?? "",
      controller: new AbortController(),
    };
    jobs.set(id, job);

    const runScan = (async (): Promise<boolean> => {
      let activeTarget = target;
      let activeRetry = retry;
      let activeSeq = startedAt;
      const current = () =>
        !job.controller.signal.aborted && jobs.get(id) === job && isSeqValid(activeSeq, path, root);
      for (;;) {
        const next = job.pendingRecheck;
        if (next) {
          job.pendingRecheck = undefined;
          activeTarget = next.target;
          activeRetry ||= next.retry;
          activeSeq = Math.max(activeSeq, next.startedAt);
        }
        try {
          const eligible = await activeTarget.allowed(await readConfigDocument(path));
          if (!current()) return false;
          if (!eligible) {
            // 直接删除占位会丢失等待期间合并的请求，交回原循环按最新目标和配置复核。
            if (job.pendingRecheck) continue;
            if (deleteJob(id, job) && job.status) onStatusChange?.();
            return false;
          }
          bindAliases(path, root, activeTarget.workspaceKeys);
          const scan = await scanDependencyProjects(root, eligible, job.controller.signal);
          if (!current()) return false;
          // 扫描途中若又收到激活/调度通知，必须在删除/复用/启动前立刻重扫以捕获新建的 Cargo.lock 或 pom.xml。
          if (job.pendingRecheck) continue;
          const { projects, incomplete } = scan;
          if (!projects.length && !incomplete) {
            if (deleteJob(id, job) && job.status) onStatusChange?.();
            return true;
          }
          const revision = incomplete ? "" : JSON.stringify([eligible, projects]);
          if (!activeRetry && !incomplete && job.revision === revision && job.status) {
            job.phase = "settled";
            return true;
          }
          job.phase = "running";
          job.status = "checking";
          job.revision = revision;
          onStatusChange?.();
          enqueueRun(id, job, activeTarget, projects, incomplete, activeSeq);
          return true;
        } catch (error) {
          if (!current()) return false;
          // 旧扫描抛错时删除或中止占位会连同已受理的复核一起丢失。
          // 由原扫描串行接手，既保留取消隔离，也让 dispose 等到整轮结束。
          if (job.pendingRecheck) {
            job.revision = "";
            continue;
          }
          if (!job.status) deleteJob(id, job);
          else failJob(job);
          throw error;
        }
      }
    })();

    activeScans.add(runScan);
    try {
      return await runScan;
    } finally {
      activeScans.delete(runScan);
    }
  }

  return {
    currentCancelSeq: () => cancelSeq,
    async activate(
      path: string,
      workspaceKey: string,
      resolveTarget: () => Promise<DependencyTarget>,
      resolveAliasRoot: () => Promise<string>,
    ) {
      const startedAt = cancelSeq;
      const aKey = aliasKey(path, workspaceKey);
      const boundId = aliasToJobId.get(aKey);
      const observed = admissionSeq;
      let target: DependencyTarget;
      try {
        if (!autoFetch(await readConfigDocument(path))) return;
        if (!isSeqValid(startedAt, path)) return;
        target = await resolveTarget();
      } catch (error) {
        if (boundId && isSeqValid(startedAt, path)) {
          // 联接可能已从 A 改向 B。只对已识别的路径复核当前目录，不能凭历史绑定处罚 A 或新建任务。
          const root = await resolveAliasRoot().catch(() => undefined);
          if (aliasToJobId.get(aKey) === boundId && isSeqValid(startedAt, path, root)) {
            const job = root && jobs.get(key(path, root));
            if (!job) aliasToJobId.delete(aKey);
            else if (job.admittedAt <= observed) {
              bindAliases(path, job.root, [workspaceKey]);
              failJob(job);
            }
          }
        }
        throw error;
      }
      if (!isSeqValid(startedAt, path, target.root)) return;
      bindAliases(path, target.root, target.workspaceKeys);
      await schedule(target, false, startedAt);
    },
    status(path: string, root: string) {
      return jobs.get(key(path, root))?.status;
    },
    rootsFor(path: string) {
      const pKey = pathKey(path);
      const roots = new Set<string>();
      for (const job of jobs.values()) {
        if (pathKey(job.path) === pKey) roots.add(job.root);
      }
      return [...roots];
    },
    cancel,
    async dispose() {
      disposed = true;
      cancel();
      await Promise.allSettled(activeScans);
      await tail;
    },
    schedule,
  };
}
