import type { LspSettingsSnapshot } from "@lcode/shared";
import { readConfigDocument } from "#src/domains/extensions/remote-sync/configDocument.js";
import type { prepareCargo } from "./lspCargo.js";
import {
  checkCargoProjects,
  scanCargoProjects,
  type CargoProjectSnapshot,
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
  onReloadPublished?: () => void,
) {
  const jobs = new Map<string, Job>();
  // 1:1 反向索引：(configPathKey, workspaceKey) -> jobId；目录联接改向时自动驱逐旧根别名，防止错伤无关就绪项目。
  const aliasToJobId = new Map<string, string>();
  const activeScans = new Set<Promise<unknown>>();
  let tail = Promise.resolve();
  let disposed = false;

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

  function failReady(job: Job) {
    const id = key(job.path, job.root);
    if (jobs.get(id) !== job || job.status !== "ready") return;
    job.phase = "settled";
    job.status = "failed";
    job.revision = "";
    onStatusChange?.();
  }

  function enqueueRun(
    id: string,
    job: Job,
    initialTarget: DependencyTarget,
    initialProjects: CargoProjectSnapshot[],
    initialIncomplete: boolean,
    initialSeq: number,
  ) {
    tail = tail.then(async () => {
      if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      let activeSeq = initialSeq;
      const ok =
        initialProjects.length > 0 &&
        (await checkCargoProjects(
          initialTarget,
          job,
          initialProjects,
          prepare,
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
        try {
          const eligible = await next.target.allowed(await readConfigDocument(job.path));
          if (job.controller.signal.aborted || jobs.get(id) !== job) return;
          if (!eligible) {
            if (deleteJob(id, job)) onStatusChange?.();
            return;
          }
          bindAliases(job.path, job.root, next.target.workspaceKeys);
          scan = await scanCargoProjects(job.root, job.controller.signal);
        } catch {
          if (job.controller.signal.aborted || jobs.get(id) !== job) return;
          // 复查阶段读取配置或清单异常时不能沿用旧轮次 ok=true，置为 failed 并清指纹以允许重试。
          finalOk = false;
          job.revision = "";
          break;
        }
        if (job.controller.signal.aborted || jobs.get(id) !== job) return;
        if (job.pendingRecheck) continue;
        const { projects, incomplete } = scan;
        if (!projects.length && !incomplete) {
          if (deleteJob(id, job)) onStatusChange?.();
          return;
        }
        const revision = incomplete ? "" : JSON.stringify(projects);
        if (!next.retry && !incomplete && job.revision === revision) continue;
        job.revision = revision;
        job.status = "checking";
        onStatusChange?.();
        const recheckOk =
          projects.length > 0 &&
          (await checkCargoProjects(
            next.target,
            job,
            projects,
            prepare,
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
    retry = false,
    startedAt = cancelSeq,
  ): Promise<boolean> {
    const { path, root } = target;
    if (!isSeqValid(startedAt, path, root)) return false;
    const id = key(path, root);
    const existing = jobs.get(id);
    if (retry && existing?.status !== "failed") return false;
    if (existing && (existing.phase === "scanning" || existing.phase === "running")) {
      // 根因：此前仅在 checking/fetching 合并 pendingTarget，扫描期重叠调度会共享占位并静默丢弃新 Cargo.lock。
      // 修复依据：扫描期与运行期统一合并到单一状态机槽位的 pendingRecheck，禁止启动并行扫描。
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
      status: existing?.status,
      revision: existing?.revision ?? "",
      controller: new AbortController(),
    };
    jobs.set(id, job);

    const runScan = (async (): Promise<boolean> => {
      let activeTarget = target;
      let activeRetry = retry;
      let activeSeq = startedAt;
      try {
        for (;;) {
          const eligible = await activeTarget.allowed(await readConfigDocument(path));
          if (
            job.controller.signal.aborted ||
            jobs.get(id) !== job ||
            !isSeqValid(activeSeq, path, root)
          ) {
            return false;
          }
          if (!eligible) {
            if (deleteJob(id, job) && job.status) onStatusChange?.();
            return false;
          }
          bindAliases(path, root, activeTarget.workspaceKeys);
          const scan = await scanCargoProjects(root, job.controller.signal);
          if (
            job.controller.signal.aborted ||
            jobs.get(id) !== job ||
            !isSeqValid(activeSeq, path, root)
          ) {
            return false;
          }
          // 扫描途中若又收到激活/调度通知，必须在删除/复用/启动前立刻重扫以捕获新建的 Cargo.lock。
          if (job.pendingRecheck) {
            const next = job.pendingRecheck;
            job.pendingRecheck = undefined;
            activeTarget = next.target;
            activeRetry = activeRetry || next.retry;
            activeSeq = Math.max(activeSeq, next.startedAt);
            continue;
          }
          const { projects, incomplete } = scan;
          if (!projects.length && !incomplete) {
            if (deleteJob(id, job) && job.status) onStatusChange?.();
            return true;
          }
          const revision = incomplete ? "" : JSON.stringify(projects);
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
        }
      } catch (error) {
        if (
          job.controller.signal.aborted ||
          jobs.get(id) !== job ||
          !isSeqValid(activeSeq, path, root)
        ) {
          return false;
        }
        if (!job.status) deleteJob(id, job);
        else {
          job.phase = "settled";
          failReady(job);
        }
        throw error;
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
      verifyAliasTarget?: (expectedRoot: string) => Promise<boolean>,
    ) {
      const startedAt = cancelSeq;
      const aKey = aliasKey(path, workspaceKey);
      const boundId = aliasToJobId.get(aKey);
      const boundJob = boundId ? jobs.get(boundId) : undefined;
      const ready = boundJob?.status === "ready" ? boundJob : undefined;
      let target: DependencyTarget;
      try {
        if (!autoFetch(await readConfigDocument(path))) return;
        if (!isSeqValid(startedAt, path)) return;
        target = await resolveTarget();
      } catch (error) {
        if (ready && isSeqValid(startedAt, path, ready.root)) {
          // 联接失效或改向到其他目标时，仅清理旧别名映射，绝不将健康的原规范根置为 failed。
          const stillBoundToRoot = verifyAliasTarget
            ? await verifyAliasTarget(ready.root).catch(() => false)
            : true;
          if (stillBoundToRoot) failReady(ready);
          else if (aliasToJobId.get(aKey) === boundId) aliasToJobId.delete(aKey);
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
    cancel,
    async dispose() {
      disposed = true;
      cancel();
      await Promise.allSettled([...activeScans]);
      await tail;
    },
    schedule,
  };
}
