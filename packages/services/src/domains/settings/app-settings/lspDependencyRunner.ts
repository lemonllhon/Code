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
import {
  listMavenManifests,
  mavenProjectVersion,
  type MavenRunResult,
  type prepareMaven,
} from "./lspMaven.js";
import { pathKey } from "./lspSettingsHelpers.js";

export type DependencyAllowance = {
  rust: boolean;
  java: boolean;
};

export type DependencyTarget = {
  path: string;
  packsRoot: string;
  root: string;
  workspaceKeys: string[];
  allowed: (document: Record<string, unknown>) => Promise<DependencyAllowance | false>;
};

export type DependencyJobHandle = {
  status?: LspSettingsSnapshot["dependencyStatus"];
  controller: AbortController;
};

export async function cargoProjectVersion(root: string, manifest: string, signal?: AbortSignal) {
  if (signal?.aborted) return undefined;
  const file = await cargoManifestPath(root, manifest);
  if (!file || signal?.aborted) return undefined;
  const stamps = await Promise.all(
    [file, join(dirname(file), "Cargo.lock")].map(async (path) => {
      const stat = await lstat(path, { bigint: true });
      return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    }),
  );
  return { kind: "cargo" as const, manifest, file, stamps: stamps.join(":") };
}

export type DependencyProjectSnapshot =
  | NonNullable<Awaited<ReturnType<typeof cargoProjectVersion>>>
  | NonNullable<Awaited<ReturnType<typeof mavenProjectVersion>>>;

export async function scanDependencyProjects(
  root: string,
  allowance: DependencyAllowance,
  signal?: AbortSignal,
) {
  let incomplete = false;
  // 发现与指纹读取之间文件可能被移除。真实 I/O 故障须保留失败事实，但不能阻断其他工程。
  function unavailable(error: unknown) {
    if (!signal?.aborted && (error as NodeJS.ErrnoException)?.code !== "ENOENT") incomplete = true;
    return undefined;
  }
  const projects: DependencyProjectSnapshot[] = [];

  if (allowance.rust && !signal?.aborted) {
    const cargoManifests = (await listCargoManifests(root, unavailable, signal)).sort();
    if (signal?.aborted) return { projects: [] as DependencyProjectSnapshot[], incomplete: false };
    const cargoEntries = await Promise.all(
      cargoManifests.map((manifest) =>
        cargoProjectVersion(root, manifest, signal).catch(unavailable),
      ),
    );
    projects.push(...cargoEntries.filter((x): x is NonNullable<typeof x> => Boolean(x)));
  }

  if (allowance.java && !signal?.aborted) {
    const mavenManifests = (await listMavenManifests(root, unavailable, signal)).sort();
    if (signal?.aborted) return { projects: [] as DependencyProjectSnapshot[], incomplete: false };
    const mavenEntries = await Promise.all(
      mavenManifests.map((manifest) =>
        mavenProjectVersion(root, manifest, signal).catch(unavailable),
      ),
    );
    projects.push(...mavenEntries.filter((x): x is NonNullable<typeof x> => Boolean(x)));
  }

  return { projects, incomplete };
}

export async function checkDependencyProjects(
  target: DependencyTarget,
  job: DependencyJobHandle,
  projects: DependencyProjectSnapshot[],
  prepareCargoFn: typeof prepareCargo,
  prepareMavenFn: typeof prepareMaven,
  onStatusChange?: () => void,
  onReloadPublished?: (path: string, doc: Record<string, unknown> | undefined) => void,
) {
  const { path, packsRoot, root, allowed } = target;
  const { signal } = job.controller;
  // Windows 下按规范化路径键计算互斥锁哈希，消除盘符大小写差异导致的跨锁并发。
  const lockKey = createHash("sha256").update(pathKey(root)).digest("hex");
  const release = await acquireFileLock(`${path}.cargo-${lockKey}`, [], 0, 0, {
    reclaimDeadOwners: true,
  });
  try {
    const needsCargo = projects.some((p) => p.kind === "cargo");
    const needsMaven = projects.some((p) => p.kind === "maven");
    const runCargo = needsCargo
      ? await prepareCargoFn(root, undefined, undefined, signal)
      : undefined;
    const runMaven = needsMaven
      ? await prepareMavenFn(root, packsRoot, undefined, undefined, signal)
      : undefined;
    if (signal.aborted) return false;
    if ((needsCargo && !runCargo && !needsMaven) || (needsMaven && !runMaven && !needsCargo)) {
      return false;
    }

    async function current(project: DependencyProjectSnapshot) {
      // 启动前单项复核失败等同于该项失效，不能放行命令，也不能中断其余工程。
      const verified = await (
        project.kind === "cargo"
          ? cargoProjectVersion(root, project.manifest, signal)
          : mavenProjectVersion(root, project.manifest, signal)
      ).catch(() => undefined);
      return verified?.stamps === project.stamps;
    }

    async function kindAllowed(doc: Record<string, unknown>, kind: "cargo" | "maven") {
      const allowance = await allowed(doc);
      if (!allowance) return false;
      return kind === "cargo" ? allowance.rust : allowance.java;
    }

    const start = async (project: DependencyProjectSnapshot, offline: boolean) => {
      const approved = async () =>
        (await kindAllowed(await readConfigDocument(path), project.kind)) &&
        (await current(project)) &&
        !signal.aborted;
      const report = () => {
        job.status = offline ? "checking" : "fetching";
        onStatusChange?.();
      };
      // 锁内只复核并同步启动，不能等待退出，否则关闭或撤权也会被阻塞。
      const launch = async (spawn: () => Promise<MavenRunResult>) => {
        const started = await withFileLock(path, async () => {
          if (!(await approved())) return;
          return { completion: spawn().catch(() => "aborted" as const) };
        });
        return started?.completion ?? "aborted";
      };
      if (project.kind === "cargo") {
        if (!runCargo) return "failed" as const;
        return launch(() => {
          report();
          return runCargo(project.file, offline, signal);
        });
      }
      // Maven 在异步准备后可能连续启动多个进程。入口复核不能替代逐次准入，
      // 且必须先释放入口锁，再让 runner 调用 launch，避免重入同一配置锁。
      if (!runMaven) return "failed" as const;
      if (!(await withFileLock(path, approved)) || signal.aborted) return "aborted" as const;
      report();
      return runMaven(project.file, offline, signal, launch).catch(() => "aborted" as const);
    };

    let failed = false;
    const downloaded: DependencyProjectSnapshot[] = [];
    for (const project of projects) {
      if (signal.aborted) return false;
      const probe = await start(project, true);
      if (probe === "ok") continue;
      if (probe === "failed" && (await start(project, false)) === "ok") downloaded.push(project);
      else failed = true;
    }
    if (downloaded.length) {
      let writtenDoc: Record<string, unknown> | undefined;
      const written = await updateConfigDocument(path, async (doc) => {
        for (const project of downloaded) {
          if (!(await kindAllowed(doc, project.kind)) || !(await current(project)))
            return undefined;
        }
        if (!signal.aborted) {
          writtenDoc = { ...doc, lspReloadToken: randomUUID() };
          return writtenDoc;
        }
        return undefined;
      });
      if (!written) return false;
      onReloadPublished?.(path, writtenDoc);
    }
    return !failed;
  } finally {
    await release();
  }
}
