import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRemoteWorkspaceIdentity } from "../runtime-environment/remote-workspace-identity.js";
import { withFileLock } from "../../node/privateFilePersistence.js";
import {
  isMemoryStoragePermissionError,
  localMemoryStoragePath,
  memoryStorageErrorCode,
  MemoryStorageDirectories,
  ProjectMemoryStorageError,
  readMemoryStorageFile,
  publishMemoryStorageFile,
} from "../../node/projectMemoryStorageIO.js";
import {
  FILE_LIMIT,
  copyMemoryFiles,
  memoryFileBaseline,
  verifyMemoryWritable,
} from "../../node/projectMemoryStorageTransfer.js";
export {
  isMemoryStoragePermissionError,
  ProjectMemoryStorageError,
} from "../../node/projectMemoryStorageIO.js";

export type ProjectMemoryStorageLocation = "profile" | "workspace";
export interface ProjectMemoryStorageInput {
  cliStorageRoot: string;
  workspaceIdentity?: string;
  workspacePath: string;
  storageLocation?: ProjectMemoryStorageLocation;
  storageRevision?: number;
}

function assertLocation(location: unknown): asserts location is ProjectMemoryStorageLocation {
  if (location !== "profile" && location !== "workspace")
    throw new ProjectMemoryStorageError("invalid_marker");
}
function workspaceKey(input: ProjectMemoryStorageInput): string {
  const path = resolve(input.workspacePath);
  return (
    input.workspaceIdentity?.trim() || (process.platform === "win32" ? path.toLowerCase() : path)
  );
}

export function resolveProjectMemoryRoot(input: ProjectMemoryStorageInput): string {
  const location = input.storageLocation ?? "profile";
  assertLocation(location);
  if (location === "workspace") {
    const identity = input.workspaceIdentity?.trim();
    if (isRemoteWorkspaceIdentity(identity ?? ""))
      throw new ProjectMemoryStorageError("unsupported_scope");
    const projectRoot = localMemoryStoragePath(input.workspacePath);
    // 原因：同物理路径的本地project identity仍是不同scope，不能共用一份项目内记忆。
    return identity
      ? join(
          projectRoot,
          ".lcode",
          "memories",
          createHash("sha256").update(identity).digest("hex").slice(0, 16),
          "memory",
        )
      : join(projectRoot, ".lcode", "memory");
  }
  const path = resolve(input.workspacePath);
  const hash = createHash("sha256").update(workspaceKey(input)).digest("hex").slice(0, 16);
  const slug = input.workspaceIdentity?.trim()
    ? "project"
    : basename(path)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/gu, "-")
        .replace(/^-+|-+$/gu, "")
        .slice(0, 48) || "project";
  return join(input.cliStorageRoot, "memories", "projects", `${slug}-${hash}`, "memory");
}

const MARKER_BYTES = 4096 + FILE_LIMIT * 68;
type LocationMarker = {
  schemaVersion: 1 | 2 | 3;
  workspaceKey: string;
  location: ProjectMemoryStorageLocation;
  storageRevision?: number;
  fallbackBaseline?: string[];
  pendingRead?: true;
};

function assertStorageRevision(revision: number | undefined): void {
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0))
    throw new ProjectMemoryStorageError("invalid_marker");
}

function isOlderPreparation(
  marker: LocationMarker | undefined,
  revision: number | undefined,
): boolean {
  return (
    marker?.storageRevision !== undefined &&
    (revision === undefined || revision < marker.storageRevision)
  );
}

async function readMarker(
  path: string,
  key: string,
  directories: MemoryStorageDirectories,
): Promise<LocationMarker | undefined> {
  const bytes = await readMemoryStorageFile(path, MARKER_BYTES, directories);
  if (!bytes) return undefined;
  let marker;
  try {
    marker = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ProjectMemoryStorageError("invalid_marker");
  }
  if (
    !marker ||
    typeof marker !== "object" ||
    ![1, 2, 3].includes(marker.schemaVersion) ||
    marker.workspaceKey !== key
  )
    throw new ProjectMemoryStorageError("invalid_marker");
  assertLocation(marker.location);
  const versioned =
    marker.schemaVersion === 2 ||
    (marker.schemaVersion === 3 && marker.storageRevision !== undefined);
  const fallback = marker.fallbackBaseline !== undefined;
  const pending = marker.pendingRead === true;
  if (
    (marker.schemaVersion === 3) !== (fallback || pending) ||
    Object.keys(marker).length !== 3 + Number(versioned) + Number(fallback) + Number(pending)
  )
    throw new ProjectMemoryStorageError("invalid_marker");
  if (versioned) {
    if (typeof marker.storageRevision !== "number")
      throw new ProjectMemoryStorageError("invalid_marker");
    assertStorageRevision(marker.storageRevision);
  }
  if (
    fallback &&
    (marker.location !== "workspace" ||
      !Array.isArray(marker.fallbackBaseline) ||
      marker.fallbackBaseline.length > FILE_LIMIT ||
      marker.fallbackBaseline.some(
        (id: unknown) => typeof id !== "string" || !/^[a-f0-9]{64}$/u.test(id),
      ))
  )
    throw new ProjectMemoryStorageError("invalid_marker");
  return marker;
}

/** 仅查询已准备且匹配当前偏好版本的实际位置。查看记忆不能发起迁移或创建目录。 */
export async function readPreparedMemoryLocation(
  input: ProjectMemoryStorageInput,
): Promise<ProjectMemoryStorageLocation | undefined> {
  assertStorageRevision(input.storageRevision);
  const location = input.storageLocation ?? "profile";
  assertLocation(location);
  const profile = resolveProjectMemoryRoot({ ...input, storageLocation: "profile" });
  const path = join(dirname(profile), "storage-location.json");
  try {
    const marker = await readMarker(path, workspaceKey(input), new MemoryStorageDirectories());
    if (!marker || marker.location !== location || marker.storageRevision !== input.storageRevision)
      return undefined;
    return marker.fallbackBaseline ? "profile" : location;
  } catch (error) {
    if (memoryStorageErrorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function withStorageLocks<T>(
  roots: string[],
  run: (directories: MemoryStorageDirectories) => Promise<T>,
) {
  const directories = new MemoryStorageDirectories();
  for (const root of roots) {
    await directories.chain(root, true);
    await directories.chain(join(dirname(root), "memory-state"), true);
  }
  const locks = [
    ...new Set(roots.map((root) => join(dirname(root), "memory-state", "writer"))),
  ].sort((left, right) =>
    process.platform === "win32"
      ? left.toLowerCase().localeCompare(right.toLowerCase())
      : left.localeCompare(right),
  );
  const lock = async (index: number, operation: () => Promise<T>): Promise<T> => {
    if (index === locks.length) return operation();
    await directories.validate();
    try {
      const info = await lstat(`${locks[index]!}.lock`);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new ProjectMemoryStorageError("invalid_path");
    } catch (error) {
      if (memoryStorageErrorCode(error) !== "ENOENT") throw error;
    }
    return withFileLock(locks[index]!, () => lock(index + 1, operation));
  };
  return lock(0, async () => {
    await directories.validate();
    for (const path of locks) {
      const info = await lstat(`${path}.lock`);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new ProjectMemoryStorageError("invalid_path");
    }
    return run(directories);
  });
}

function containsPath(left: string, right: string) {
  const value = relative(left, right);
  return !isAbsolute(value) && value !== ".." && !value.startsWith(`..${sep}`);
}

function checkSeparateRoots(profile: string, workspace: string) {
  if (
    containsPath(profile, workspace) ||
    containsPath(workspace, profile) ||
    containsPath(join(dirname(profile), "memory-state"), workspace) ||
    containsPath(join(dirname(workspace), "memory-state"), profile)
  )
    throw new ProjectMemoryStorageError("invalid_path");
}

type PrepareInput = ProjectMemoryStorageInput & {
  storageLocation: ProjectMemoryStorageLocation;
  previousStorageLocation?: ProjectMemoryStorageLocation;
};

interface PreparedMemory {
  rootDir: string;
  copiedCount: number;
  conflictCount: number;
  effectiveLocation?: ProjectMemoryStorageLocation;
}

function needsProjectRoot(input: PrepareInput, marker: LocationMarker | undefined) {
  if (input.storageLocation === "workspace") return true;
  if (isOlderPreparation(marker, input.storageRevision)) return false;
  if (marker?.pendingRead) return true;
  if (marker?.fallbackBaseline) return false;
  return marker?.location === "workspace" || input.previousStorageLocation === "workspace";
}

export async function prepareProjectMemoryStorage(input: PrepareInput): Promise<PreparedMemory> {
  assertLocation(input.storageLocation);
  assertStorageRevision(input.storageRevision);
  if (input.previousStorageLocation !== undefined) assertLocation(input.previousStorageLocation);
  const preferred = resolveProjectMemoryRoot(input);
  const profile = localMemoryStoragePath(
    resolveProjectMemoryRoot({ ...input, storageLocation: "profile" }),
  );
  const key = workspaceKey(input);
  if (Buffer.byteLength(key, "utf8") > 2048) throw new ProjectMemoryStorageError("invalid_marker");
  const directories = new MemoryStorageDirectories();
  await directories.chain(profile, true);
  await directories.chain(join(dirname(profile), "memory-state"), true);
  const markerPath = join(dirname(profile), "storage-location.json");
  const initial = await readMarker(markerPath, key, directories);

  async function prepare(
    workspace?: string,
    readOnly = false,
  ): Promise<PreparedMemory | undefined> {
    const roots = workspace && !readOnly ? [profile, workspace] : [profile];
    return withStorageLocks(roots, async (pins) => {
      const marker = await readMarker(markerPath, key, pins);
      const fallback = readOnly && input.storageLocation === "workspace";
      const result: PreparedMemory = {
        rootDir: fallback ? profile : preferred,
        copiedCount: 0,
        conflictCount: 0,
        ...(fallback ? { effectiveLocation: "profile" } : {}),
      };
      // 老会话和无版本 CLI 不能覆盖更新的选择，也不能反向复制或复活已删除记忆。
      if (isOlderPreparation(marker, input.storageRevision)) {
        if (input.previousStorageLocation !== undefined)
          throw new ProjectMemoryStorageError("revision_conflict");
        return result;
      }
      if (
        marker?.storageRevision !== undefined &&
        marker.storageRevision === input.storageRevision &&
        marker.location !== input.storageLocation
      )
        throw new ProjectMemoryStorageError("revision_conflict");
      if (!workspace && needsProjectRoot(input, marker)) return undefined;

      await verifyMemoryWritable(result.rootDir, pins);
      const explicitSwitch =
        input.previousStorageLocation !== undefined &&
        input.previousStorageLocation !== input.storageLocation;
      const unchanged =
        marker?.location === input.storageLocation &&
        marker.storageRevision === input.storageRevision;
      if (
        unchanged &&
        !marker.pendingRead &&
        fallback === Boolean(marker.fallbackBaseline) &&
        (!explicitSwitch || fallback)
      )
        return result;

      // 标记保存偏好版本，临时回退不能伪装成设置切换。同一版本恢复只补齐新增或修改过的文件。
      // 待读取只描述尚未导入的项目文件，不能把正在使用的本机目录误当成项目目录。
      const previous =
        marker?.pendingRead && input.storageLocation === "profile"
          ? "workspace"
          : marker?.fallbackBaseline
            ? "profile"
            : (input.previousStorageLocation ?? marker?.location ?? "profile");
      let baseline: string[] | undefined;
      if (fallback) {
        baseline =
          marker?.fallbackBaseline?.slice() ??
          (previous === "workspace" ? await memoryFileBaseline(profile, pins) : []);
      }
      let pendingRead: true | undefined;
      if (workspace && (fallback || previous !== input.storageLocation)) {
        const source = result.rootDir === profile ? workspace : profile;
        const copied = await copyMemoryFiles(source, result.rootDir, pins, {
          readOnly,
          skip: source === profile ? marker?.fallbackBaseline : undefined,
          imported: baseline,
        });
        if (copied) Object.assign(result, copied);
        // 无法读取不是空目录。保留待补齐状态，后续获得权限时仅执行一次。
        else if (unchanged && marker.pendingRead && fallback === Boolean(marker.fallbackBaseline))
          return result;
        else pendingRead = true;
      }
      if (baseline && baseline.length > FILE_LIMIT)
        throw new ProjectMemoryStorageError("budget_exceeded");
      const next: LocationMarker = {
        workspaceKey: key,
        location: input.storageLocation,
        schemaVersion: fallback || pendingRead ? 3 : input.storageRevision === undefined ? 1 : 2,
        storageRevision: input.storageRevision,
        fallbackBaseline: baseline,
        pendingRead,
      };
      if (
        !(await publishMemoryStorageFile(
          markerPath,
          Buffer.from(JSON.stringify(next)),
          pins,
          Boolean(marker),
        ))
      )
        throw new ProjectMemoryStorageError("invalid_marker");
      return result;
    });
  }

  // 只持有 profile 锁时发现另一个会话切换到了项目，先释放，再按全局顺序取得双根锁。
  if (!needsProjectRoot(input, initial)) {
    const result = await prepare();
    if (result) return result;
  }
  const workspace = resolveProjectMemoryRoot({ ...input, storageLocation: "workspace" });
  checkSeparateRoots(profile, workspace);
  try {
    const result = await prepare(workspace);
    if (result) return result;
  } catch (error) {
    // 安装目录可能可以读取，却无法创建 .lcode 或 writer.lock。释放全部锁后只锁本机根，
    // 重新核对同一项目和版本。资料目录自己的错误不能通过改写项目规避。
    if (!isMemoryStoragePermissionError(error)) throw error;
    const path = (error as NodeJS.ErrnoException).path;
    if (path && containsPath(dirname(profile), path)) throw error;
    const result = await prepare(workspace, true);
    if (result) return result;
  }
  throw new ProjectMemoryStorageError("invalid_marker");
}
