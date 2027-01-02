import {
  LCODE_AGENT_RUNTIME,
  LCODE_AGENT_PROVIDER,
  type RemoteResourcePackageId,
} from "@lcode/shared";
import type { IRemoteBackend, RemoteEnvironment } from "@lcode/server/remote/backend.js";
import {
  REMOTE_BASE,
  type DeployLoggers,
  type RemoteAssetDeployOptions,
  waitForClose,
} from "@lcode/server/remote/deployShared.js";
import type { RemoteAssetInstaller } from "@lcode/server/remote/remoteAssetInstaller.js";
import { buildWriteLiteralFileCommand } from "@lcode/server/remote/posixShell.js";
import { deployDevelopmentLCodeAgentRuntime } from "@lcode/server/remote/lcodeAgentDevDeploy.js";
import {
  buildRemoteAgentBundleWrapper,
  isRemoteAgentBundleWrapperCurrent,
  REMOTE_AGENT_BUNDLE_NAME,
} from "@lcode/server/remote/lcodeAgentBundleWrapper.js";
import {
  deployRemoteAgentWrapper,
  isWslBackend,
} from "@lcode/server/remote/lcodeAgentWrapperDeploy.js";
import {
  buildRemoteAgentBuiltinPluginRequiredPaths,
  buildRemoteAgentOfficialPluginDir,
  buildRemoteAgentOfficialPluginRequiredPaths,
  buildRemoteAgentOfficialPluginSourceRelativePath,
  REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS,
  REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS,
  REMOTE_LANGUAGE_SERVER_COMPONENT_ID,
  REMOTE_LANGUAGE_SERVER_PROGRAMS,
  REMOTE_LANGUAGE_SERVER_SUBDIR_NAME,
} from "@lcode/server/remote/lcodeAgentOfficialPluginAssets.js";
import { deployRemoteLanguageServersIfPresent } from "./lcodeLanguageServerDeploy.js";
import { repairLegacyRemoteOfficialPluginDirectoryPermissions } from "@lcode/server/remote/lcodeAgentOfficialPluginPermissionRepair.js";
import {
  checkRemoteAssetComponentIdentity,
  writeRemoteAssetComponentMeta,
} from "@lcode/server/remote/remoteAssetLiveIdentity.js";
import {
  assertRemoteBundleCapabilities,
  checkRemoteBundleCapabilities,
  PROJECT_NATIVE_AGENT_MARKERS,
} from "./remoteBundleCapabilityCheck.js";
import { findMissingRemotePaths } from "./remoteBatchPathCheck.js";

const REMOTE_AGENT_RUNTIME_BASE = `${REMOTE_BASE}/agents`;

export interface DeployLCodeAgentRuntimeOptions extends RemoteAssetDeployOptions {
  platformArch: string;
  installer: RemoteAssetInstaller;
  selectedResourcePackageIds?: RemoteResourcePackageId[];
  previousRemoteAppVersion?: string;
  force?: boolean;
}

function isSelectedLCodeAgentComponent(
  componentId: string,
  selectedResourcePackageIds: readonly RemoteResourcePackageId[] | undefined,
): boolean {
  return (
    !selectedResourcePackageIds ||
    selectedResourcePackageIds.includes(componentId as RemoteResourcePackageId)
  );
}

function deployActionLabel(installer: RemoteAssetInstaller): string {
  return installer.mode === "remote-download" ? "download required" : "upload required";
}

async function shouldSkipLCodeAgentDeploy(params: {
  backend: IRemoteBackend;
  remoteProviderDir: string;
  remoteBinaryPath: string;
  remoteBundlePath: string;
  runtimeResourceDir: string;
  expectedArtifactSha256: string | null;
  hasSplitLanguageServers: boolean;
  componentId: string;
  platformArch: string;
  previousRemoteAppVersion?: string;
  force: boolean;
  installer: RemoteAssetInstaller;
  loggers: DeployLoggers;
  signal?: AbortSignal;
}): Promise<boolean> {
  if (params.force) {
    return false;
  }

  if (!params.expectedArtifactSha256) {
    params.loggers.logWarn(
      `[remote-assets] ${deployActionLabel(params.installer)}: component=${params.componentId} reason=manifest SHA unavailable`,
    );
    return false;
  }

  const identityDecision = await checkRemoteAssetComponentIdentity(params.backend, {
    componentId: params.componentId,
    platformArch: params.platformArch,
    expectedIdentity: { sha256: params.expectedArtifactSha256 },
    previousRemoteAppVersion: params.previousRemoteAppVersion,
    signal: params.signal,
  });
  if (identityDecision.shouldDeploy) {
    params.loggers.logWarn(
      `[remote-assets] ${deployActionLabel(params.installer)}: component=${params.componentId} reason=${identityDecision.reason}`,
    );
    return false;
  }

  const requiredPluginPaths = params.hasSplitLanguageServers
    ? buildRemoteAgentBuiltinPluginRequiredPaths(params.remoteProviderDir)
    : [
        ...buildRemoteAgentOfficialPluginRequiredPaths(params.remoteProviderDir),
        ...REMOTE_LANGUAGE_SERVER_PROGRAMS.map(
          (file) =>
            `${buildRemoteAgentOfficialPluginDir(params.remoteProviderDir)}/language-servers/${file}`,
        ),
      ];
  // 根因：原先在身份比对前无条件对每个成员串行发起 backend.exists，连接与升级会逐项等待远端往返。
  // 修复依据：仅在 SHA 命中后执行单次批量 POSIX 文件存在性探测，合并校验 wrapper、bundle 与插件必需文件。
  const missingPaths = await findMissingRemotePaths(params.backend, [
    params.remoteBinaryPath,
    params.remoteBundlePath,
    ...requiredPluginPaths,
  ]);
  if (missingPaths.includes(params.remoteBinaryPath)) {
    params.loggers.logWarn(
      `[remote-assets] ${deployActionLabel(params.installer)}: component=${params.componentId} reason=remote wrapper missing path=${params.remoteBinaryPath}`,
    );
    return false;
  }
  if (missingPaths.includes(params.remoteBundlePath)) {
    params.loggers.logWarn(
      `[remote-assets] ${deployActionLabel(params.installer)}: component=${params.componentId} reason=remote bundle missing path=${params.remoteBundlePath}`,
    );
    return false;
  }
  if (missingPaths.length > 0) {
    params.loggers.logWarn(
      `[remote-assets] ${deployActionLabel(params.installer)}: component=${params.componentId} reason=official plugin assets missing paths=${missingPaths.join(",")}`,
    );
    return false;
  }

  if (isWslBackend(params.backend)) {
    try {
      const remoteWrapper = await params.backend.readFile(params.remoteBinaryPath);
      if (!isRemoteAgentBundleWrapperCurrent(remoteWrapper, params.runtimeResourceDir)) {
        params.loggers.logWarn(
          `[remote-assets] ${deployActionLabel(params.installer)}: component=${params.componentId} reason=wsl wrapper stale path=${params.remoteBinaryPath}`,
        );
        return false;
      }
    } catch (_err) {
      // 读取 WSL wrapper 失败时触发重部署恢复，不跳过。
      void _err;
      return false;
    }
  }

  const capabilities = await checkRemoteBundleCapabilities(
    params.backend,
    `${REMOTE_BASE}/node`,
    params.remoteBundlePath,
    PROJECT_NATIVE_AGENT_MARKERS,
  );
  if (capabilities.shouldDeploy) {
    params.loggers.logWarn(`[remote-assets] ${params.componentId}: ${capabilities.reason}`);
    return false;
  }
  params.loggers.log(
    `[lcode-agent-deploy] ${LCODE_AGENT_PROVIDER}: 制品 SHA ${params.expectedArtifactSha256} 已部署，跳过`,
  );
  return true;
}

/**
 * 部署 LCode Agent runtime 到远程机器。
 *
 * 生产态按 manifest SHA 判断 `glm` 与独立 `language-servers` 组件是否变化；
 * 常规升级若仅更新 `lcode.cjs` 而不改动语言服务器，直接按 SHA 复用远端 140MB+ 语言服务器目录。
 */
export async function deployLCodeAgentRuntime(
  backend: IRemoteBackend,
  env: RemoteEnvironment,
  options: DeployLCodeAgentRuntimeOptions,
  loggers: DeployLoggers,
): Promise<void> {
  const provider = LCODE_AGENT_PROVIDER;
  const runtime = LCODE_AGENT_RUNTIME;
  const componentId = provider;
  if (!isSelectedLCodeAgentComponent(componentId, options.selectedResourcePackageIds)) {
    loggers.log(`[lcode-agent-deploy] ${provider}: 未选择资源包 ${componentId}，跳过检查和部署`);
    return;
  }

  const binaryName = runtime.resolveEntrySegments(env.platform).at(-1);
  if (!binaryName) {
    loggers.logWarn(`[lcode-agent-deploy] ${provider}: 无法解析 agent 入口名称，跳过部署`);
    return;
  }

  const remoteProviderDir = `${REMOTE_AGENT_RUNTIME_BASE}/${runtime.bundledResourceDir}`;
  const remoteVersionFile = `${remoteProviderDir}/.version`;
  const remoteBinaryPath = `${remoteProviderDir}/${binaryName}`;
  const remoteBundlePath = `${remoteProviderDir}/${REMOTE_AGENT_BUNDLE_NAME}`;
  const remoteOfficialPluginDir = buildRemoteAgentOfficialPluginDir(remoteProviderDir);

  if (
    await deployDevelopmentLCodeAgentRuntime(
      backend,
      {
        runtimeVersion: runtime.version,
        runtimeResourceDir: runtime.bundledResourceDir,
        platformArch: options.platformArch,
        remoteProviderDir,
        remoteVersionFile,
        remoteBinaryPath,
        force: Boolean(options.force),
      },
      loggers,
    )
  ) {
    return;
  }

  let expectedArtifactSha256: string | null = null;
  let expectedLanguageServersSha256: string | null = null;
  try {
    [expectedArtifactSha256, expectedLanguageServersSha256] = await Promise.all([
      options.installer.resolveComponentSha256?.(componentId).then((value) => value ?? null) ??
        Promise.resolve(null),
      options.installer
        .resolveComponentSha256?.(REMOTE_LANGUAGE_SERVER_COMPONENT_ID)
        .then((value) => value ?? null) ?? Promise.resolve(null),
    ]);
  } catch (error) {
    loggers.logWarn(
      `[lcode-agent-deploy] ${provider}: 读取 manifest SHA 失败，将重新部署: ${String(error)}`,
    );
  }
  const hasSplitLanguageServers = Boolean(expectedLanguageServersSha256);
  const explicitForce = Boolean(options.force);

  const skippedGlm = await shouldSkipLCodeAgentDeploy({
    backend,
    remoteProviderDir,
    remoteBinaryPath,
    remoteBundlePath,
    runtimeResourceDir: runtime.bundledResourceDir,
    expectedArtifactSha256,
    hasSplitLanguageServers,
    componentId,
    platformArch: options.platformArch,
    previousRemoteAppVersion: options.previousRemoteAppVersion,
    force: explicitForce,
    installer: options.installer,
    loggers,
    signal: options.signal,
  });

  if (!skippedGlm) {
    loggers.log(`[lcode-agent-deploy] ${provider}: 开始部署 v${runtime.version}...`);
    const permissionRepairSucceeded = await repairLegacyRemoteOfficialPluginDirectoryPermissions({
      backend,
      loggers,
      remoteOfficialPluginDir,
    });
    const installBundle = () =>
      options.installer.installFile({
        componentId,
        sourceRelativePath: `${runtime.bundledResourceDir}/${options.platformArch}/${REMOTE_AGENT_BUNDLE_NAME}`,
        remotePath: remoteBundlePath,
        executable: false,
        forceRefresh: explicitForce,
      });
    const installOfficialPluginPackages = () =>
      options.installer.installDirectory({
        componentId,
        sourceRelativePath: buildRemoteAgentOfficialPluginSourceRelativePath({
          runtimeResourceDir: runtime.bundledResourceDir,
          platformArch: options.platformArch,
        }),
        remoteDir: remoteOfficialPluginDir,
        requiredRelativePaths: hasSplitLanguageServers
          ? [...REMOTE_AGENT_BUILTIN_PLUGIN_REQUIRED_RELATIVE_PATHS]
          : [...REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS],
        ...(hasSplitLanguageServers
          ? { preserveExistingSubdirs: [REMOTE_LANGUAGE_SERVER_SUBDIR_NAME] }
          : {
              executableRelativePaths: REMOTE_LANGUAGE_SERVER_PROGRAMS.map(
                (file) => `language-servers/${file}`,
              ),
            }),
        forceRefresh: explicitForce,
      });

    if (permissionRepairSucceeded) {
      await installBundle();
      await installOfficialPluginPackages();
    } else {
      await installOfficialPluginPackages();
      await installBundle();
    }
    await assertRemoteBundleCapabilities(
      backend,
      `${REMOTE_BASE}/node`,
      remoteBundlePath,
      PROJECT_NATIVE_AGENT_MARKERS,
    );
    await deployRemoteAgentWrapper({
      backend,
      content: buildRemoteAgentBundleWrapper(runtime.bundledResourceDir),
      remoteWrapperPath: remoteBinaryPath,
    });

    const versionStream = await backend.exec(
      buildWriteLiteralFileCommand(remoteVersionFile, runtime.version),
    );
    await waitForClose(versionStream);
    if (expectedArtifactSha256) {
      await writeRemoteAssetComponentMeta(backend, {
        id: componentId,
        version: runtime.version,
        sha256: expectedArtifactSha256,
        platformArch: options.platformArch,
      });
    }
    loggers.log(`[lcode-agent-deploy] ${provider}: 部署完成 v${runtime.version}`);
  }

  await deployRemoteLanguageServersIfPresent({
    backend,
    remoteProviderDir,
    platformArch: options.platformArch,
    expectedSha256: expectedLanguageServersSha256,
    force: explicitForce,
    installer: options.installer,
    loggers,
    signal: options.signal,
  });
}
