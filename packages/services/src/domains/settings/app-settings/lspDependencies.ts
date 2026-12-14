import { createHash, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LspSettingsSnapshot } from "@lcode/shared";
import { acquireFileLock, withFileLock } from "@lcode/shared/node";
import {
  readConfigDocument,
  updateConfigDocument,
} from "#src/domains/extensions/remote-sync/configDocument.js";
import { cargoManifestPath, listCargoManifests, type prepareCargo } from "./lspCargo.js";

type Target = {
  path: string;
  root: string;
  allowed: (document: Record<string, unknown>) => Promise<boolean>;
};
type Job = {
  status: NonNullable<LspSettingsSnapshot["dependencyStatus"]>;
  controller: AbortController;
  revision: string;
  path: string;
  root: string;
  /** 检查/拉取进行中再次收到激活通知时挂起待复核目标，当前轮次结束后自动比对最新 Cargo.lock。 */
  pendingTarget?: Target;
};

async function version(root: string, manifest: string) {
  const file = await cargoManifestPath(root, manifest);
  if (!file) return;
  const stamps = await Promise.all(
    [file, join(dirname(file), "Cargo.lock")].map(async (path) => {
      const stat = await lstat(path, { bigint: true });
      return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    }),
  );
  return { manifest, file, stamps: stamps.join(":") };
}

type Project = NonNullable<Awaited<ReturnType<typeof version>>>;

async function checkProjects(
  target: Target,
  job: Job,
  projects: Project[],
  prepare: typeof prepareCargo,
  onStatusChange?: () => void,
  onReloadPublished?: () => void,
) {
  const { path, root, allowed } = target;
  const { signal } = job.controller;
  const key = createHash("sha256").update(root).digest("hex");
  const release = await acquireFileLock(`${path}.cargo-${key}`, [], 0, 0, {
    reclaimDeadOwners: true,
  });
  try {
    const run = await prepare(root);
    if (!run) return false;
    async function current(project: Project) {
      return (await version(root, project.manifest))?.stamps === project.stamps;
    }
    const start = async (project: Project, offline: boolean) => {
      // 只在配置锁内完成复核和启动。等待子进程时必须允许用户关闭开关或撤权。
      const started = await withFileLock(path, async () => {
        if (
          !(await allowed(await readConfigDocument(path))) ||
          !(await current(project)) ||
          signal.aborted
        )
          return;
        job.status = offline ? "checking" : "fetching";
        onStatusChange?.();
        return { completion: run(project.file, offline, signal).catch(() => "aborted" as const) };
      });
      return started?.completion;
    };
    let failed = false;
    const downloaded: Project[] = [];
    for (const project of projects) {
      if (signal.aborted) return false;
      const probe = await start(project, true);
      if (probe === "ok") continue;
      if (probe === "failed" && (await start(project, false)) === "ok") downloaded.push(project);
      else failed = true;
    }
    if (downloaded.length) {
      const written = await updateConfigDocument(path, async (doc) => {
        if (!(await allowed(doc))) return;
        for (const project of downloaded) if (!(await current(project))) return;
        if (!signal.aborted) return { ...doc, lspReloadToken: randomUUID() };
      });
      if (!written) return false;
      onReloadPublished?.();
    }
    return !failed;
  } finally {
    await release();
  }
}

export function createLspDependencies(
  prepare: typeof prepareCargo,
  onStatusChange?: () => void,
  onReloadPublished?: () => void,
) {
  const jobs = new Map<string, Job>();
  let tail = Promise.resolve();
  let disposed = false;
  const key = (path: string, root: string) => JSON.stringify([path, root]);
  function cancel(path?: string, root?: string) {
    for (const [id, job] of jobs) {
      if ((path && job.path !== path) || (root && job.root !== root)) continue;
      jobs.delete(id);
      job.controller.abort();
      onStatusChange?.();
    }
  }
  async function schedule(target: Target, retry = false, replacing?: Job): Promise<boolean> {
    const { path, root, allowed } = target;
    const id = key(path, root);
    const previous = jobs.get(id);
    if (disposed || (retry && previous?.status !== "failed")) return false;
    if (!replacing && (previous?.status === "checking" || previous?.status === "fetching")) {
      // 根因：任务运行期间再次触发 schedule 直接返回，导致中途修改的 Cargo.lock 新版本被忽略且旧检查结束后误报 ready。
      // 修复依据：记录待复核目标，在当前轮次结束时保持 checking 状态复查最新指纹，未变再提交终态，有变则无缝衔接新轮次。
      previous.pendingTarget = target;
      return true;
    }
    if (!(await allowed(await readConfigDocument(path)))) {
      if (replacing && jobs.get(id) === replacing && jobs.delete(id)) onStatusChange?.();
      return false;
    }
    const manifests = (await listCargoManifests(root)).sort();
    const projects = (await Promise.all(manifests.map((name) => version(root, name)))).filter(
      (p): p is Project => Boolean(p),
    );
    if (disposed || jobs.get(id) !== previous) return false;
    if (!projects.length) {
      // 根因：移除 Cargo 清单或锁文件后删除任务记录却未广播，导致设置页与侧栏保留过期状态。
      // 修复依据：仅在确实移除了旧任务记录时触发 onStatusChange 通知客户端同步清空。
      if (jobs.delete(id)) onStatusChange?.();
      return true;
    }
    const revision = JSON.stringify(projects);
    if (!retry && previous?.revision === revision) return true;
    const job: Job = {
      path,
      root,
      controller: new AbortController(),
      status: "checking",
      revision,
      pendingTarget: replacing?.pendingTarget,
    };
    if (replacing) replacing.pendingTarget = undefined;
    jobs.set(id, job);
    onStatusChange?.();
    tail = tail.then(async () => {
      if (job.controller.signal.aborted) return;
      const ok = await checkProjects(
        target,
        job,
        projects,
        prepare,
        onStatusChange,
        onReloadPublished,
      ).catch(() => false);
      if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      let finalOk = ok;
      while (job.pendingTarget && !disposed) {
        const recheck = job.pendingTarget;
        job.pendingTarget = undefined;
        try {
          await schedule(recheck, false, job);
        } catch {
          // 根因：复查阶段读取配置或清单异常时若吞错沿用旧轮次 ok=true，会误报 ready 且使手动 retryDependencies 返回 conflict。
          // 修复依据：无法核实待复查目标时必须置为 failed 并清除旧指纹，允许手动重试或下次激活自动重检。
          finalOk = false;
          job.revision = "";
          break;
        }
        if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      }
      job.status = finalOk ? "ready" : "failed";
      onStatusChange?.();
    });
    return true;
  }
  return {
    status(path: string, root: string) {
      return jobs.get(key(path, root))?.status;
    },
    cancel,
    async dispose() {
      disposed = true;
      cancel();
      await tail;
    },
    schedule,
  };
}
