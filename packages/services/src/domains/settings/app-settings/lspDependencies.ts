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
    async schedule(target: Target, retry = false) {
      const { path, root, allowed } = target;
      const id = key(path, root);
      const previous = jobs.get(id);
      if (disposed || (retry && previous?.status !== "failed")) return false;
      if (previous?.status === "checking" || previous?.status === "fetching") return true;
      if (!(await allowed(await readConfigDocument(path)))) return false;
      const manifests = (await listCargoManifests(root)).sort();
      const projects = (await Promise.all(manifests.map((name) => version(root, name)))).filter(
        (p): p is Project => Boolean(p),
      );
      if (disposed || jobs.get(id) !== previous) return false;
      if (!projects.length) {
        jobs.delete(id);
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
      };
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
        job.status = ok ? "ready" : "failed";
        onStatusChange?.();
      });
      return true;
    },
  };
}
