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

export function autoFetch(document: Record<string, unknown>) {
  return document.lspAutoFetchDependencies === true;
}

type Target = {
  path: string;
  root: string;
  workspaceKeys: string[];
  allowed: (document: Record<string, unknown>) => Promise<boolean>;
};
type Job = {
  status?: LspSettingsSnapshot["dependencyStatus"];
  workspaceKeys: Set<string>;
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

async function scanProjects(root: string) {
  let incomplete = false;
  // 发现与指纹读取之间文件可能被移除。真实 I/O 故障须保留失败事实，但不能阻断其他工程。
  function unavailable(error: unknown) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true;
    return undefined;
  }
  const manifests = (await listCargoManifests(root, unavailable)).sort();
  const projects = (
    await Promise.all(manifests.map((name) => version(root, name).catch(unavailable)))
  ).filter((p): p is Project => Boolean(p));
  return { projects, incomplete };
}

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
      // 启动前单项复核失败等同于该项失效，不能放行命令，也不能中断其余工程。
      const verified = await version(root, project.manifest).catch(() => undefined);
      return verified?.stamps === project.stamps;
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
      if (job.status) onStatusChange?.();
    }
  }
  function failReady(job: Job) {
    if (jobs.get(key(job.path, job.root)) !== job || job.status !== "ready") return;
    job.status = "failed";
    job.revision = "";
    onStatusChange?.();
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
    // 首次扫描之前若表中没有记录，关闭再开启后旧扫描仍会看到 undefined === undefined，
    // 从而抢占新轮次。先登记不对外展示的占位，取消和提交均按同一任务身份判定。
    const owner: Job = previous ?? {
      path,
      root,
      workspaceKeys: new Set(),
      controller: new AbortController(),
      revision: "",
    };
    jobs.set(id, owner);
    let scan;
    try {
      const eligible = await allowed(await readConfigDocument(path));
      if (jobs.get(id) !== owner) return false;
      if (!eligible) {
        if (jobs.delete(id) && owner.status) onStatusChange?.();
        return false;
      }
      for (const workspaceKey of target.workspaceKeys) owner.workspaceKeys.add(workspaceKey);
      scan = await scanProjects(root);
    } catch (error) {
      if (jobs.get(id) !== owner) return false;
      if (!owner.status) jobs.delete(id);
      else failReady(owner);
      throw error;
    }
    if (jobs.get(id) !== owner) return false;
    const { projects, incomplete } = scan;
    if (!projects.length && !incomplete) {
      // 根因：移除 Cargo 清单或锁文件后删除任务记录却未广播，导致设置页与侧栏保留过期状态。
      // 修复依据：仅在确实移除了旧任务记录时触发 onStatusChange 通知客户端同步清空。
      if (jobs.delete(id) && owner.status) onStatusChange?.();
      return true;
    }
    const revision = incomplete ? "" : JSON.stringify(projects);
    if (!retry && !incomplete && previous?.revision === revision) return true;
    const job: Job = {
      ...owner,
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
      const ok =
        projects.length > 0 &&
        (await checkProjects(
          target,
          job,
          projects,
          prepare,
          onStatusChange,
          onReloadPublished,
        ).catch(() => false));
      if (job.controller.signal.aborted || jobs.get(id) !== job) return;
      let finalOk = ok && !incomplete;
      while (job.pendingTarget && !disposed) {
        const recheck = job.pendingTarget;
        job.pendingTarget = undefined;
        try {
          await schedule(recheck, false, job);
        } catch {
          if (jobs.get(id) !== job) return;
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
    async activate(path: string, workspaceKey: string, resolve: () => Promise<Target>) {
      // 初次读取配置或本机设置可能在 schedule 前失败。仅失效此前核实过的同一就绪任务，
      // 不在读取失败时解析陌生路径，也不允许迟到的异常覆盖撤权或重开后的任务。
      const ready = [...jobs.values()].find(
        (job) => job.path === path && job.status === "ready" && job.workspaceKeys.has(workspaceKey),
      );
      let target;
      try {
        if (!autoFetch(await readConfigDocument(path))) return;
        target = await resolve();
      } catch (error) {
        if (ready) failReady(ready);
        throw error;
      }
      await schedule(target);
    },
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
