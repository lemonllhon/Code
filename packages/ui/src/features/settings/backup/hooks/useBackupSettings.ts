import { useGitBackup } from "./useGitBackup.js";
import { useAutomaticBackup } from "./useAutomaticBackup.js";
import type { useGitBackupRouting } from "./useGitBackupRouting.js";
import type { IGitBackupService } from "@lcode/services";

export function useBackupSettings(
  route: ReturnType<typeof useGitBackupRouting>,
  providerService: IGitBackupService | null,
) {
  const separateHost = route.connectionKind !== "local-ready" || route.service !== providerService;
  const localConnection = useGitBackup({
    service: providerService,
    target: separateHost ? null : route.target,
    workspaceCandidates: separateHost ? undefined : route.workspaceCandidates,
    connectionKind: "local-ready",
    destinationOnly: true,
  });
  const remoteConnection = useGitBackup({
    ...route,
    service: separateHost ? route.service : null,
    destinationOnly: true,
  });
  const git = useAutomaticBackup(route.service, "git", route.target);
  const providers = useAutomaticBackup(providerService, "providers");
  // 同一 Host 的管理与业务表单共享控制器；远端始终单独路由，不能借用本机凭据。
  return {
    separateHost,
    localConnection,
    gitConnection: separateHost ? remoteConnection : localConnection,
    git,
    providers,
    gitShared: separateHost ? git : providers,
  };
}

export type BackupSettingsController = ReturnType<typeof useBackupSettings>;
