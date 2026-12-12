/* eslint-disable max-lines -- 开发态 agent 部署包含本地打包、远端 owner staging 与 wrapper 安装，后续独立拆分上传事务。 */
import { LCODE_AGENT_PROVIDER, resolveLCodeRuntimeEnv } from "@lcode/shared";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdtemp, readdir, readFile, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { IRemoteBackend } from "@lcode/server/remote/backend.js";
import {
  buildRemoteChmodExecutableCommand,
  buildRemoteMoveCommand,
  REMOTE_BASE,
  type DeployLoggers,
  waitForClose,
} from "@lcode/server/remote/deployShared.js";
import {
  buildWriteLiteralFileCommand,
  quotePosixPathArg,
} from "@lcode/server/remote/posixShell.js";
import { createTarGzArchive } from "@lcode/server/remote/localTarGz.js";
import {
  buildRemoteAgentBundleWrapper,
  isRemoteAgentBundleWrapperCurrent,
  REMOTE_AGENT_BUNDLE_NAME,
} from "@lcode/server/remote/lcodeAgentBundleWrapper.js";
import {
  assertRemoteBundleCapabilities,
  PROJECT_NATIVE_AGENT_MARKERS,
} from "./remoteBundleCapabilityCheck.js";
import {
  deployRemoteAgentWrapper,
  isWslBackend,
} from "@lcode/server/remote/lcodeAgentWrapperDeploy.js";
import {
  REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME,
  REMOTE_AGENT_OFFICIAL_PLUGIN_INCLUDED_TOP_LEVEL_PATHS,
  REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES,
  REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS,
  buildRemoteAgentOfficialPluginDir,
  buildRemoteAgentOfficialPluginRequiredPaths,
} from "@lcode/server/remote/lcodeAgentOfficialPluginAssets.js";
import { repairLegacyRemoteOfficialPluginDirectoryPermissions } from "@lcode/server/remote/lcodeAgentOfficialPluginPermissionRepair.js";
import {
  type DevelopmentLanguageServers,
  resolveDevelopmentLanguageServers,
} from "./lcodeAgentDevLanguageServers.js";

const DEV_AGENT_BUNDLE_RELATIVE_PATH = "apps/lcode-cli/packages/cli/dist/lcode.cjs";
const DEV_AGENT_BUNDLE_ENV = "LCODE_REMOTE_DEV_AGENT_BUNDLE";
const REMOTE_DEV_AGENT_BUNDLE_NAME = REMOTE_AGENT_BUNDLE_NAME;
const REMOTE_DEV_AGENT_VERSION_FILE_NAME = ".dev-version";

interface DeployDevelopmentLCodeAgentRuntimeParams {
  platformArch: string;
  runtimeVersion: string;
  runtimeResourceDir: string;
  remoteProviderDir: string;
  remoteVersionFile: string;
  remoteBinaryPath: string;
  force: boolean;
}

function findUpward(relativePath: string): { rootDir: string; path: string } | null {
  let current = resolve(process.cwd());
  while (true) {
    const candidate = join(current, relativePath);
    if (existsSync(candidate)) {
      return { rootDir: current, path: candidate };
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function shouldUseDevelopmentAgentBundle(): boolean {
  if (resolveLCodeRuntimeEnv(process.env) !== "development") {
    return false;
  }

  const explicit = process.env[DEV_AGENT_BUNDLE_ENV]?.trim().toLowerCase();
  if (explicit === "0" || explicit === "false") {
    return false;
  }
  if (explicit === "1" || explicit === "true") {
    return true;
  }

  // Vitest 里仓库真实 dist 可能存在；默认关闭，避免普通部署测试误走开发态分支。
  return !process.env.VITEST;
}

function resolveDevelopmentAgentBundle(): {
  repoRoot: string;
  localBundlePath: string;
} | null {
  if (!shouldUseDevelopmentAgentBundle()) {
    return null;
  }
  const found = findUpward(DEV_AGENT_BUNDLE_RELATIVE_PATH);
  return found ? { repoRoot: found.rootDir, localBundlePath: found.path } : null;
}

type PackageFile = [source: string, member: string];

// 只选一次资源，避免哈希和上传之间生成的预构建改变本次部署的来源。
async function developmentPackageFiles(
  repoRoot: string,
  servers: DevelopmentLanguageServers,
): Promise<PackageFile[]> {
  await assertDevelopmentOfficialPluginRequiredAssets(servers.root, "language-servers");
  const files: PackageFile[] = servers.members.map((name) => [
    join(servers.root, name),
    `language-servers/${name}`,
  ]);
  for (const packageName of REMOTE_AGENT_OFFICIAL_PLUGIN_PACKAGE_NAMES) {
    // 插件迁入 plugins 后，旧 packages 路径会阻断整个开发态 Agent 上传。
    const directory = packageName === "node-repl-host" ? "packages" : "plugins";
    const root = join(repoRoot, "apps", "lcode-cli", directory, packageName);
    await assertDevelopmentOfficialPluginRequiredAssets(root, packageName);
    const entries = new Set(await readdir(root));
    for (const member of REMOTE_AGENT_OFFICIAL_PLUGIN_INCLUDED_TOP_LEVEL_PATHS) {
      const source = join(root, member);
      if (entries.has(member)) files.push([source, `${packageName}/${member}`]);
    }
  }
  return files;
}

async function computeDevelopmentAgentAssetsSha256(
  localBundlePath: string,
  files: PackageFile[],
): Promise<string> {
  const hash = createHash("sha256");
  hash.update("bundle:lcode.cjs\n");
  hash.update(await readFile(localBundlePath));
  for (const [source, member] of files) {
    await hashLocalPath(hash, source, member);
  }
  return hash.digest("hex");
}

async function hashLocalPath(
  hash: ReturnType<typeof createHash>,
  filePath: string,
  relativePath: string,
): Promise<void> {
  const fileStat = await lstat(filePath);
  if (fileStat.isDirectory()) {
    hash.update(`dir:${relativePath}\n`);
    const children = (await readdir(filePath)).sort((left, right) =>
      left.localeCompare(right, "en"),
    );
    for (const child of children) {
      await hashLocalPath(hash, join(filePath, child), `${relativePath}/${child}`);
    }
    return;
  }

  if (fileStat.isSymbolicLink()) {
    hash.update(`symlink:${relativePath}:${await readlink(filePath)}\n`);
    return;
  }

  if (!fileStat.isFile()) {
    return;
  }

  hash.update(`file:${relativePath}:${fileStat.mode & 0o777}:${fileStat.size}\n`);
  hash.update(await readFile(filePath));
}

async function assertDevelopmentOfficialPluginRequiredAssets(
  packageRoot: string,
  packageName: string,
): Promise<void> {
  const packagePrefix = `${packageName}/`;
  for (const requiredRelativePath of REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS) {
    if (!requiredRelativePath.startsWith(packagePrefix)) continue;
    const localRelativePath = requiredRelativePath.slice(packagePrefix.length);
    const requiredPath = join(packageRoot, ...localRelativePath.split("/"));
    if (!(await lstat(requiredPath).catch(() => undefined))?.isFile()) {
      throw new Error(
        `[lcode-agent-deploy] missing official plugin required asset: ${requiredPath}`,
      );
    }
  }
}

async function findMissingRemoteOfficialPluginAssetPaths(params: {
  backend: IRemoteBackend;
  remoteProviderDir: string;
  executables: string[];
}): Promise<string[]> {
  const missingPaths: string[] = [];
  const required = buildRemoteAgentOfficialPluginRequiredPaths(params.remoteProviderDir);
  const packages = buildRemoteAgentOfficialPluginDir(params.remoteProviderDir);
  for (const file of params.executables) required.push(`${packages}/language-servers/${file}`);
  for (const remotePath of required) {
    if (!(await params.backend.exists(remotePath))) {
      missingPaths.push(remotePath);
    }
  }
  return missingPaths;
}

async function shouldSkipDevelopmentLCodeAgentDeploy(params: {
  backend: IRemoteBackend;
  remoteVersionFile: string;
  remoteDevVersionFile: string;
  remoteBinaryPath: string;
  remoteBundlePath: string;
  runtimeResourceDir: string;
  runtimeVersion: string;
  devVersion: string;
  force: boolean;
  missingOfficialPluginAssetPaths: string[];
  loggers: DeployLoggers;
}): Promise<boolean> {
  if (params.force) {
    return false;
  }

  let remoteVersion: string;
  let remoteDevVersion: string;
  try {
    remoteVersion = (await params.backend.readFile(params.remoteVersionFile)).trim();
    remoteDevVersion = (await params.backend.readFile(params.remoteDevVersionFile)).trim();
  } catch {
    return false;
  }

  if (remoteVersion !== params.runtimeVersion || remoteDevVersion !== params.devVersion) {
    return false;
  }

  if (!(await params.backend.exists(params.remoteBinaryPath))) {
    return false;
  }

  if (isWslBackend(params.backend)) {
    try {
      const remoteWrapper = await params.backend.readFile(params.remoteBinaryPath);
      if (!isRemoteAgentBundleWrapperCurrent(remoteWrapper, params.runtimeResourceDir)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  if (!(await params.backend.exists(params.remoteBundlePath))) {
    return false;
  }

  if (params.missingOfficialPluginAssetPaths.length > 0) {
    return false;
  }

  params.loggers.log(`[lcode-agent-deploy] ${LCODE_AGENT_PROVIDER}: 开发态 lcode.cjs 未变化，跳过`);
  return true;
}

async function uploadDevelopmentOfficialPluginPackages(params: {
  backend: IRemoteBackend;
  files: PackageFile[];
  executables: string[];
  remoteProviderDir: string;
  loggers: DeployLoggers;
}): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), "lcode-remote-agent-packages-"));
  const packagesDir = join(tempDir, REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME);
  const archivePath = join(tempDir, `${REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME}.tar.gz`);
  try {
    for (const [source, member] of params.files) {
      await cp(source, join(packagesDir, member), { recursive: true });
    }
    await createTarGzArchive(archivePath, [
      {
        sourcePath: packagesDir,
        archivePath: REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME,
      },
    ]);

    const ownerSuffix = `${Date.now()}-${randomUUID()}`;
    // 开发态官方插件曾使用固定 packages.tar.gz；多个部署 owner 会覆盖彼此的上传。
    // archive/extract 使用同一 owner 后缀，失败清理不会误删其他部署者的文件。
    const remoteArchivePath = `${params.remoteProviderDir}/${REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME}.tar.gz-${ownerSuffix}`;
    const remoteExtractDir = `${params.remoteProviderDir}/${REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME}.extract-${ownerSuffix}`;
    const extractedPackagesDir = `${remoteExtractDir}/${REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME}`;
    const cleanupRemoteStaging = async (): Promise<void> => {
      try {
        const cleanupStream = await params.backend.exec(
          `rm -f ${quotePosixPathArg(remoteArchivePath)} && rm -rf ${quotePosixPathArg(remoteExtractDir)}`,
        );
        await waitForClose(cleanupStream);
      } catch (error) {
        params.loggers.logWarn(
          `[lcode-agent-deploy] ${LCODE_AGENT_PROVIDER}: 清理 owner staging 失败 (${ownerSuffix}): ${String(error)}`,
        );
      }
    };
    params.loggers.log(`[lcode-agent-deploy] ${LCODE_AGENT_PROVIDER}: 开发态上传官方插件资源`);
    try {
      await params.backend.upload(archivePath, remoteArchivePath);
      await repairLegacyRemoteOfficialPluginDirectoryPermissions({
        backend: params.backend,
        loggers: params.loggers,
        remoteOfficialPluginDir: buildRemoteAgentOfficialPluginDir(params.remoteProviderDir),
      });
      const stream = await params.backend.exec(
        [
          "set -eu",
          `cleanup_staging() { rm -f ${quotePosixPathArg(remoteArchivePath)}; rm -rf ${quotePosixPathArg(remoteExtractDir)}; }`,
          "trap cleanup_staging EXIT HUP INT TERM",
          `rm -rf ${quotePosixPathArg(remoteExtractDir)}`,
          `mkdir -p ${quotePosixPathArg(remoteExtractDir)} ${quotePosixPathArg(params.remoteProviderDir)}`,
          `tar -xzf ${quotePosixPathArg(remoteArchivePath)} -C ${quotePosixPathArg(remoteExtractDir)}`,
          `test -d ${quotePosixPathArg(extractedPackagesDir)}`,
          // Windows 打出的 tar 不保留 POSIX 执行位，先修复本次解压的原生入口再替换旧目录。
          ...params.executables.map((file) =>
            buildRemoteChmodExecutableCommand(`${extractedPackagesDir}/language-servers/${file}`),
          ),
          `rm -rf ${quotePosixPathArg(`${params.remoteProviderDir}/${REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME}`)}`,
          buildRemoteMoveCommand(
            extractedPackagesDir,
            `${params.remoteProviderDir}/${REMOTE_AGENT_OFFICIAL_PLUGIN_DIR_NAME}`,
          ),
          "cleanup_staging",
          "trap - EXIT HUP INT TERM",
        ].join("\n"),
      );
      await waitForClose(stream);
    } catch (error) {
      await cleanupRemoteStaging();
      throw error;
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function deployDevelopmentLCodeAgentRuntime(
  backend: IRemoteBackend,
  params: DeployDevelopmentLCodeAgentRuntimeParams,
  loggers: DeployLoggers,
): Promise<boolean> {
  const developmentBundle = resolveDevelopmentAgentBundle();
  if (!developmentBundle) {
    return false;
  }

  const remoteBundlePath = `${params.remoteProviderDir}/${REMOTE_DEV_AGENT_BUNDLE_NAME}`;
  const remoteDevVersionFile = `${params.remoteProviderDir}/${REMOTE_DEV_AGENT_VERSION_FILE_NAME}`;
  const servers = await resolveDevelopmentLanguageServers({
    ...developmentBundle,
    runtimeResourceDir: params.runtimeResourceDir,
    platformArch: params.platformArch,
  });
  const files = await developmentPackageFiles(developmentBundle.repoRoot, servers);
  const devVersion = await computeDevelopmentAgentAssetsSha256(
    developmentBundle.localBundlePath,
    files,
  );
  const missingOfficialPluginAssetPaths = await findMissingRemoteOfficialPluginAssetPaths({
    backend,
    remoteProviderDir: params.remoteProviderDir,
    executables: servers.executables,
  });

  if (
    await shouldSkipDevelopmentLCodeAgentDeploy({
      backend,
      remoteVersionFile: params.remoteVersionFile,
      remoteDevVersionFile,
      remoteBinaryPath: params.remoteBinaryPath,
      remoteBundlePath,
      runtimeResourceDir: params.runtimeResourceDir,
      runtimeVersion: params.runtimeVersion,
      devVersion,
      force: params.force,
      missingOfficialPluginAssetPaths,
      loggers,
    })
  ) {
    await assertRemoteBundleCapabilities(
      backend,
      `${REMOTE_BASE}/node`,
      remoteBundlePath,
      PROJECT_NATIVE_AGENT_MARKERS,
    );
    return true;
  }

  // 远端调试使用刚构建的 lcode.cjs 和目标机器的 Node。插件 seed 与 LSP 都依赖 bundle 旁的 packages。
  loggers.log(
    `[lcode-agent-deploy] ${LCODE_AGENT_PROVIDER}: 开发态上传本地 lcode.cjs ${devVersion.slice(0, 12)}`,
  );
  const mkdirStream = await backend.exec(`mkdir -p ${quotePosixPathArg(params.remoteProviderDir)}`);
  await waitForClose(mkdirStream);

  const remoteBundleTempPath = `${remoteBundlePath}.new`;
  await backend.upload(developmentBundle.localBundlePath, remoteBundleTempPath);
  const bundleStream = await backend.exec(
    buildRemoteMoveCommand(remoteBundleTempPath, remoteBundlePath),
  );
  await waitForClose(bundleStream);
  await uploadDevelopmentOfficialPluginPackages({
    backend,
    files,
    executables: servers.executables,
    remoteProviderDir: params.remoteProviderDir,
    loggers,
  });

  await assertRemoteBundleCapabilities(
    backend,
    `${REMOTE_BASE}/node`,
    remoteBundlePath,
    PROJECT_NATIVE_AGENT_MARKERS,
  );
  const wrapperContent = buildRemoteAgentBundleWrapper(params.runtimeResourceDir);
  const markerCommands = [
    buildWriteLiteralFileCommand(remoteDevVersionFile, devVersion),
    buildWriteLiteralFileCommand(params.remoteVersionFile, params.runtimeVersion),
  ];
  await deployRemoteAgentWrapper({
    backend,
    content: wrapperContent,
    remoteWrapperPath: params.remoteBinaryPath,
  });
  const markerStream = await backend.exec(markerCommands.join(" && "));
  await waitForClose(markerStream);
  loggers.log(
    `[lcode-agent-deploy] ${LCODE_AGENT_PROVIDER}: 开发态部署完成 ${devVersion.slice(0, 12)}`,
  );
  return true;
}
