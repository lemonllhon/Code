import type { IRemoteBackend } from "@lcode/server/remote/backend.js";
import type { DeployLoggers } from "@lcode/server/remote/deployShared.js";
import type { RemoteAssetInstaller } from "@lcode/server/remote/remoteAssetInstaller.js";
import {
  buildRemoteLanguageServerDir,
  buildRemoteLanguageServerRequiredPaths,
  buildRemoteLanguageServerSourceRelativePath,
  REMOTE_LANGUAGE_SERVER_COMPONENT_ID,
  REMOTE_LANGUAGE_SERVER_PROGRAMS,
  REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS,
} from "@lcode/server/remote/lcodeAgentOfficialPluginAssets.js";
import {
  checkRemoteAssetComponentIdentity,
  writeRemoteAssetComponentMeta,
} from "@lcode/server/remote/remoteAssetLiveIdentity.js";
import { findMissingRemotePaths } from "./remoteBatchPathCheck.js";

/**
 * 独立部署内容寻址的 `language-servers` 组件。
 *
 * 常规桌面升级若仅更新 `server-bundle` 或 `lcode.cjs`，此处通过独立 SHA-256 与单次批量
 * POSIX 路径探测直接复用远端既有 ~140MB+ 语言服务器，实现跨版本零重下与零重传。
 */
export async function deployRemoteLanguageServersIfPresent(params: {
  backend: IRemoteBackend;
  remoteProviderDir: string;
  platformArch: string;
  expectedSha256: string | null;
  force: boolean;
  installer: RemoteAssetInstaller;
  loggers: DeployLoggers;
  signal?: AbortSignal;
}): Promise<void> {
  if (!params.expectedSha256) {
    return;
  }
  const componentId = REMOTE_LANGUAGE_SERVER_COMPONENT_ID;
  const actionLabel =
    params.installer.mode === "remote-download" ? "download required" : "upload required";

  if (!params.force) {
    const identity = await checkRemoteAssetComponentIdentity(params.backend, {
      componentId,
      platformArch: params.platformArch,
      expectedIdentity: { sha256: params.expectedSha256 },
      signal: params.signal,
    });
    if (!identity.shouldDeploy) {
      const missingLspPaths = await findMissingRemotePaths(
        params.backend,
        buildRemoteLanguageServerRequiredPaths(params.remoteProviderDir),
      );
      if (missingLspPaths.length === 0) {
        params.loggers.log(
          `[lcode-agent-deploy] ${componentId}: 制品 SHA ${params.expectedSha256} 已部署，跳过`,
        );
        return;
      }
      params.loggers.logWarn(
        `[remote-assets] ${actionLabel}: component=${componentId} reason=language server assets missing paths=${missingLspPaths.join(",")}`,
      );
    } else {
      params.loggers.logWarn(
        `[remote-assets] ${actionLabel}: component=${componentId} reason=${identity.reason}`,
      );
    }
  }

  params.loggers.log(`[lcode-agent-deploy] ${componentId}: 开始部署离线语言服务器...`);
  await params.installer.installDirectory({
    componentId,
    sourceRelativePath: buildRemoteLanguageServerSourceRelativePath(params.platformArch),
    remoteDir: buildRemoteLanguageServerDir(params.remoteProviderDir),
    requiredRelativePaths: [...REMOTE_LANGUAGE_SERVER_REQUIRED_RELATIVE_PATHS],
    executableRelativePaths: [...REMOTE_LANGUAGE_SERVER_PROGRAMS],
    forceRefresh: params.force,
  });
  await writeRemoteAssetComponentMeta(params.backend, {
    id: componentId,
    version: "1.0.0",
    sha256: params.expectedSha256,
    platformArch: params.platformArch,
  });
  params.loggers.log(`[lcode-agent-deploy] ${componentId}: 部署完成`);
}
