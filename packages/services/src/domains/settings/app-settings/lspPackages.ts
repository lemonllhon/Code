import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import {
  isLCodeFileLockTimeoutError,
  type LspOptionalId,
  type LspSettingsChange,
  type LspSettingsFailure,
} from "@lcode/shared";
import { acquireFileLock, lspPacks } from "@lcode/shared/node";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { LspInstallError, sdkArchive, verifiedFile } from "./lspDownloads.js";

type Request = Extract<LspSettingsChange, { kind: "package" }>;
type Result = Promise<void | LspSettingsFailure>;
export type PackageInstaller = (
  base: string,
  request: Request,
  publish: (apply: () => Promise<void>) => Result,
) => Result;

const marker = ".lcode-install.json";
const log = createServiceLogger("lsp-packages");
async function cleanup(path: string) {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    log.warn(undefined, "Could not remove temporary language server files");
  }
}
const packFor = (id: LspOptionalId) =>
  id === "jdtls" ? "java" : id === "csharp-ls" ? "csharp" : "dart";
const packPath = (base: string, id: LspOptionalId) => join(base, packFor(id), id);
const isMusl = () =>
  process.platform === "linux" &&
  !("glibcVersionRuntime" in (process.report.getReport() as { header: object }).header);
const statIfPresent = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });

async function checkDirectory(path: string) {
  const info = await statIfPresent(path);
  if (info && !info.isDirectory()) throw new LspInstallError("unmanaged");
  return Boolean(info);
}

async function owned(target: string, name: string) {
  if (!(await checkDirectory(dirname(target))) || !(await checkDirectory(target))) return false;
  const file = join(target, marker);
  const info = await statIfPresent(file);
  if (!info?.isFile() || info.size > 1024) return false;
  try {
    const record = JSON.parse(await readFile(file, "utf8"));
    return record?.owner === "lcode" && record.name === name;
  } catch {
    return false;
  }
}

export async function managedPack(base: string, id: LspOptionalId) {
  try {
    return (await checkDirectory(base)) && (await owned(packPath(base, id), id));
  } catch {
    return false;
  }
}

export async function managedRuntimeSdk(base: string, id: Exclude<LspOptionalId, "dart">) {
  try {
    const name = id === "jdtls" ? "jdk" : "dotnet";
    return (await checkDirectory(base)) && (await owned(join(base, "runtimes", name), name));
  } catch {
    return false;
  }
}

async function findPosixExecutable(candidates: readonly string[], toolName: string) {
  const checked = new Set<string>();
  const pathDirs = (process.env.PATH ?? "")
    .split(delimiter)
    .filter((entry) => entry && isAbsolute(entry));
  for (const file of [...candidates, ...pathDirs.map((dir) => join(dir, toolName))]) {
    if (checked.has(file)) continue;
    checked.add(file);
    try {
      await access(file, fsConstants.X_OK);
      const info = await statIfPresent(file);
      if (info && !info.isDirectory()) return file;
    } catch (accessError) {
      // 候选工具不存在或不可执行时继续尝试下一回退路径。
      void accessError;
    }
  }
  return undefined;
}

const PYTHON_SAFE_UNZIP_SCRIPT = [
  "import os, sys, zipfile",
  "src, dst = sys.argv[1], os.path.realpath(sys.argv[2])",
  "with zipfile.ZipFile(src) as zf:",
  "  for info in zf.infolist():",
  "    target = os.path.realpath(os.path.join(dst, info.filename))",
  "    if target != dst and not target.startswith(dst + os.sep):",
  "      raise RuntimeError('Unsafe zip path: ' + info.filename)",
  "    if info.is_dir():",
  "      os.makedirs(target, exist_ok=True)",
  "      continue",
  "    os.makedirs(os.path.dirname(target), exist_ok=True)",
  "    with zf.open(info) as r, open(target, 'wb') as w:",
  "      w.write(r.read())",
  "    mode = (info.external_attr >> 16) & 0o777",
  "    if mode:",
  "      os.chmod(target, mode)",
].join("\n");

/**
 * 根因：此前硬编码 `/usr/bin/tar` 与 `/usr/bin/unzip`，在 Alpine/non-usrmerge Linux（`tar` 位于 `/bin/tar`）
 * 或未预装 `unzip` 的最小化 Linux 环境中会直接报 unsupported。
 * 修复依据：按标准 POSIX 路径与 PATH 解析 `tar`/`unzip`/`bsdtar`，并在 Linux 缺失前两者时回退到防 Zip-Slip 且保留权限位的 `python3`。
 */
async function extract(archive: string, folder: string, zip: boolean) {
  await mkdir(folder);
  const run = (command: string, args: string[]) =>
    promisify(execFile)(command, args, { windowsHide: true, timeout: 240_000, cwd: folder });
  if (process.platform === "win32") {
    const command = join(process.env.SystemRoot!, "System32", "tar.exe");
    if (!(await statIfPresent(command))) throw new LspInstallError("unsupported");
    await run(command, ["-xf", archive, "-C", folder]);
    return;
  }
  if (zip && process.platform === "linux") {
    const unzipCmd = await findPosixExecutable(["/usr/bin/unzip", "/bin/unzip"], "unzip");
    if (unzipCmd) {
      await run(unzipCmd, ["-q", archive, "-d", folder]);
      return;
    }
    const bsdtarCmd = await findPosixExecutable(["/usr/bin/bsdtar", "/bin/bsdtar"], "bsdtar");
    if (bsdtarCmd) {
      await run(bsdtarCmd, ["-xf", archive, "-C", folder]);
      return;
    }
    const pythonCmd = await findPosixExecutable(["/usr/bin/python3", "/bin/python3"], "python3");
    if (pythonCmd) {
      await run(pythonCmd, ["-c", PYTHON_SAFE_UNZIP_SCRIPT, archive, folder]);
      return;
    }
    throw new LspInstallError("unsupported");
  }
  const tarCmd = await findPosixExecutable(["/usr/bin/tar", "/bin/tar"], "tar");
  if (!tarCmd) throw new LspInstallError("unsupported");
  await run(tarCmd, ["-xf", archive, "-C", folder]);
}

async function stageDart(stage: string, request: Request) {
  const source = sdkArchive("dart", process.platform, process.arch, isMusl());
  if (!source) throw new LspInstallError("unsupported");
  const archiveName = source.url.slice(source.url.lastIndexOf("/") + 1);
  const local =
    request.action === "import" ? { name: archiveName, directory: request.directory } : undefined;
  const archive = join(stage, archiveName);
  const files = join(stage, "payload");
  await verifiedFile(archive, source, local);
  await extract(archive, files, true);
  const exe = process.platform === "win32" ? ".exe" : "";
  for (const folder of [join(files, "dart-sdk"), files]) {
    if (!(await checkDirectory(folder))) continue;
    const hasBin = (await statIfPresent(join(folder, "bin", "dart" + exe)))?.isFile();
    const snapshots = join(folder, "bin", "snapshots");
    const hasSnapshot =
      (await statIfPresent(join(snapshots, "analysis_server.dart.snapshot")))?.isFile() ||
      (await statIfPresent(join(snapshots, "analysis_server_aot.dart.snapshot")))?.isFile();
    const hasLicense = (await statIfPresent(join(folder, "LICENSE")))?.isFile();
    if (hasBin && hasSnapshot && hasLicense) {
      await writeFile(
        join(folder, "source.json"),
        JSON.stringify(
          {
            name: "dart",
            version: "3.14.3",
            archive: archiveName,
            url: source.url,
            sha256: source.hash,
            license: "BSD-3-Clause",
            licenseFile: "LICENSE",
          },
          null,
          2,
        ) + "\n",
      );
      return folder;
    }
  }
  throw new LspInstallError("invalidArchive");
}

async function stagePack(stage: string, request: Request) {
  if (request.id === "dart") return stageDart(stage, request);
  const pack = lspPacks[request.id === "jdtls" ? "java" : "csharp"];
  const archive = join(stage, pack.archive);
  const local = (name: string) =>
    request.action === "import" ? { name, directory: request.directory } : undefined;
  const files = join(stage, "payload");
  await verifiedFile(archive, { url: pack.url, hash: pack.sha256 }, local(pack.archive));
  const license = join(stage, pack.licenseFile);
  await verifiedFile(
    license,
    { url: pack.licenseUrl, hash: pack.licenseSha256 },
    local(pack.licenseFile),
  );
  await extract(archive, files, request.id === "csharp-ls");
  const entry =
    request.id === "jdtls"
      ? "plugins/org.eclipse.jdt.ls.core_1.58.0.202604151538.jar"
      : "tools/net10.0/any/CSharpLanguageServer.dll";
  if (!(await statIfPresent(join(files, entry)))?.isFile())
    throw new LspInstallError("invalidArchive");
  await rename(license, join(files, pack.licenseFile));
  await writeFile(join(files, "source.json"), JSON.stringify(pack, null, 2) + "\n");
  return files;
}

async function stageSdk(stage: string, id: LspOptionalId) {
  const source = sdkArchive(id, process.platform, process.arch, isMusl());
  if (!source) throw new LspInstallError("unsupported");
  const zip = source.url.endsWith(".zip");
  const archive = join(stage, zip ? "sdk.zip" : "sdk.tar.gz");
  const files = join(stage, "payload");
  await verifiedFile(archive, source);
  await extract(archive, files, zip);
  if (id === "csharp-ls") {
    const entry = process.platform === "win32" ? "dotnet.exe" : "dotnet";
    for (const file of [
      entry,
      "sdk/10.0.405/MSBuild.dll",
      "shared/Microsoft.NETCore.App/10.0.16/System.Private.CoreLib.dll",
    ]) {
      if (!(await statIfPresent(join(files, file)))?.isFile())
        throw new LspInstallError("invalidArchive");
    }
    return files;
  }
  const entries = await readdir(files, { withFileTypes: true });
  for (const folder of [
    files,
    ...entries.filter((item) => item.isDirectory()).map((item) => join(files, item.name)),
  ]) {
    const home =
      process.platform === "darwin" && (await checkDirectory(join(folder, "Contents", "Home")))
        ? join(folder, "Contents", "Home")
        : folder;
    const exe = process.platform === "win32" ? ".exe" : "";
    if (
      (await statIfPresent(join(home, "bin", "java" + exe)))?.isFile() &&
      (await statIfPresent(join(home, "bin", "javac" + exe)))?.isFile() &&
      (await statIfPresent(join(home, "release")))?.isFile()
    )
      return folder;
  }
  throw new LspInstallError("invalidArchive");
}

async function changePackage(
  base: string,
  request: Request,
  publish: Parameters<PackageInstaller>[2],
): Result {
  const { id, action } = request;
  if (action === "uninstallDependency" && id === "dart") return "unsupported";
  const sdk = (action === "dependency" || action === "uninstallDependency") && id !== "dart";
  const removing = action === "uninstall" || action === "uninstallDependency";
  const name = sdk ? (id === "jdtls" ? "jdk" : "dotnet") : id;
  const target = sdk ? join(base, "runtimes", name) : packPath(base, id);
  const parent = dirname(target);
  await checkDirectory(parent);
  const exists = await checkDirectory(target);
  if (exists && !(await owned(target, name))) return "unmanaged";
  if ((removing || action === "update") && !exists) return "conflict";
  const stage = await mkdtemp(join(base, ".stage-"));
  const backup = join(base, ".previous-" + randomUUID());
  let moved = false;
  let replaced = false;
  try {
    const files = removing
      ? undefined
      : sdk
        ? await stageSdk(stage, id)
        : await stagePack(stage, request);
    if (files)
      await writeFile(join(files, marker), JSON.stringify({ owner: "lcode", name }), {
        flag: "wx",
      });
    const failure = await publish(async () => {
      if (!(await checkDirectory(base))) throw new LspInstallError("conflict");
      if (!(await checkDirectory(parent))) await mkdir(parent);
      if (exists !== (await checkDirectory(target))) throw new LspInstallError("conflict");
      if (exists) {
        if (!(await owned(target, name))) throw new LspInstallError("unmanaged");
        await rename(target, backup);
        moved = true;
      }
      if (files) {
        await rename(files, target);
        replaced = true;
      }
    });
    if (failure) throw new LspInstallError(failure);
  } catch (error) {
    // 配置提交失败时安装目录也必须恢复；回滚失败的旧目录不随暂存目录删除。
    if (replaced) await rename(target, join(stage, "failed"));
    if (moved) await rename(backup, target);
    throw error;
  } finally {
    await cleanup(stage);
  }
  // 配置已提交，清理残留失败不能触发回滚或用户重试；卸载 jdtls 时一并回收工作区持久化索引缓存。
  if (moved) await cleanup(backup);
  if (removing && !sdk && id === "jdtls") await cleanup(join(base, "java", ".cache"));
}

export const installLspPackage: PackageInstaller = async (base, request, publish) => {
  try {
    if (!(await checkDirectory(base))) await mkdir(base, { recursive: true, mode: 0o700 });
    const release = await acquireFileLock(join(base, ".install"), [], 0, 0, {
      reclaimDeadOwners: true,
    });
    try {
      return await changePackage(base, request, publish);
    } finally {
      await release();
    }
  } catch (error) {
    if (isLCodeFileLockTimeoutError(error)) return "busy";
    if (error instanceof LspInstallError) return error.reason;
    return "installFailed";
  }
};
