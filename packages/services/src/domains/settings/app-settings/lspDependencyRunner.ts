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
import { pathKey } from "./lspSettingsHelpers.js";

export type DependencyTarget = {
  path: string;
  root: string;
  workspaceKeys: string[];
  allowed: (document: Record<string, unknown>) => Promise<boolean>;
};

export type DependencyJobHandle = {
  status?: LspSettingsSnapshot["dependencyStatus"];
  controller: AbortController;
};

export async function cargoProjectVersion(root: string, manifest: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  const file = await cargoManifestPath(root, manifest);
  if (!file || signal?.aborted) return;
  const stamps = await Promise.all(
    [file, join(dirname(file), "Cargo.lock")].map(async (path) => {
      const stat = await lstat(path, { bigint: true });
      return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    }),
  );
  return { manifest, file, stamps: stamps.join(":") };
}

export type CargoProjectSnapshot = NonNullable<Awaited<ReturnType<typeof cargoProjectVersion>>>;

export async function scanCargoProjects(root: string, signal?: AbortSignal) {
  let incomplete = false;
  // 发现与指纹读取之间文件可能被移除。真实 I/O 故障须保留失败事实，但不能阻断其他工程。
  function unavailable(error: unknown) {
    if (!signal?.aborted && (error as NodeJS.ErrnoException).code !== "ENOENT") incomplete = true;
    return undefined;
  }
  const manifests = (await listCargoManifests(root, unavailable, signal)).sort();
  if (signal?.aborted) return { projects: [] as CargoProjectSnapshot[], incomplete: false };
  const projects = (
    await Promise.all(
      manifests.map((name) => cargoProjectVersion(root, name, signal).catch(unavailable)),
    )
  ).filter((p): p is CargoProjectSnapshot => Boolean(p));
  return { projects, incomplete };
}

export async function checkCargoProjects(
  target: DependencyTarget,
  job: DependencyJobHandle,
  projects: CargoProjectSnapshot[],
  prepare: typeof prepareCargo,
  onStatusChange?: () => void,
  onReloadPublished?: () => void,
) {
  const { path, root, allowed } = target;
  const { signal } = job.controller;
  // Windows 下按规范化路径键计算互斥锁哈希，消除盘符大小写差异导致的跨锁并发。
  const lockKey = createHash("sha256").update(pathKey(root)).digest("hex");
  const release = await acquireFileLock(`${path}.cargo-${lockKey}`, [], 0, 0, {
    reclaimDeadOwners: true,
  });
  try {
    const run = await prepare(root, undefined, undefined, signal);
    if (!run || signal.aborted) return false;
    async function current(project: CargoProjectSnapshot) {
      // 启动前单项复核失败等同于该项失效，不能放行命令，也不能中断其余工程。
      const verified = await cargoProjectVersion(root, project.manifest, signal).catch(
        () => undefined,
      );
      return verified?.stamps === project.stamps;
    }
    const start = async (project: CargoProjectSnapshot, offline: boolean) => {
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
    const downloaded: CargoProjectSnapshot[] = [];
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
