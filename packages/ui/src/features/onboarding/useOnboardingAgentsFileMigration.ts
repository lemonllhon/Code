import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LCodeImportSessionSourceProvider,
  SettingsSyncAgentsFileCopyResult,
  SettingsSyncAgentsFileMigrationStatus,
} from "@lcode/shared";
import { useServices } from "@/shared/hooks/useServices.js";
import { logger } from "@/shared/lib/logger.js";

function normalizeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface OnboardingAgentsFileMigrationState {
  provider: LCodeImportSessionSourceProvider;
  error: string | null;
  loading: boolean;
  selected: boolean;
  status: SettingsSyncAgentsFileMigrationStatus | null;
  copy: () => Promise<SettingsSyncAgentsFileCopyResult>;
  refresh: () => Promise<void>;
  setSelected: (selected: boolean) => void;
}

export function useOnboardingAgentsFileMigration(params: {
  enabled: boolean;
  provider: LCodeImportSessionSourceProvider;
  workspacePath?: string;
  workspaceIdentity?: string;
}): OnboardingAgentsFileMigrationState {
  const { settingsSyncService } = useServices();
  const [status, setStatus] = useState<SettingsSyncAgentsFileMigrationStatus | null>(null);
  const [selected, setSelectedState] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const context = JSON.stringify([params.provider, params.workspacePath, params.workspaceIdentity]);
  const [loadedContext, setLoadedContext] = useState("");
  const [loadedService, setLoadedService] = useState<typeof settingsSyncService | null>(null);
  const revision = useRef(0);
  const current = context === loadedContext && loadedService === settingsSyncService;

  const refresh = useCallback(async () => {
    const requestRevision = ++revision.current;
    setLoadedContext(context);
    setLoadedService(settingsSyncService);
    setStatus(null);
    setSelectedState(false);
    setLoading(true);
    setError(null);
    try {
      const nextStatus = await settingsSyncService.getAgentsFileMigrationStatus({
        provider: params.provider,
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
      if (revision.current !== requestRevision) return;
      setStatus(nextStatus);
      setSelectedState(nextStatus.supported);
    } catch (loadError) {
      if (revision.current !== requestRevision) return;
      const message = normalizeError(loadError);
      logger.error("[OnboardingAgentsFileMigration] status load failed", {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
        error: message,
      });
      setError(message);
      setStatus(null);
      setSelectedState(false);
    } finally {
      if (revision.current === requestRevision) setLoading(false);
    }
  }, [
    context,
    params.provider,
    params.workspaceIdentity,
    params.workspacePath,
    settingsSyncService,
  ]);

  useEffect(() => {
    // 来源/设备变化以及退出步骤均使旧请求失效，不能把旧 Claude 路径带入 Codex 复制。
    setSelectedState(false);
    setStatus(null);
    if (params.enabled) void refresh();
    return () => {
      revision.current += 1;
    };
  }, [params.enabled, refresh]);

  const setSelected = useCallback(
    (nextSelected: boolean) => {
      setSelectedState(nextSelected && current && !loading && status?.supported === true);
    },
    [current, loading, status?.supported],
  );

  const copy = useCallback(async () => {
    if (!current || !status?.supported || loading) throw new Error("agents_file_source_not_ready");
    const requestRevision = revision.current;
    const result = await settingsSyncService.copyAgentsFileToLcodeAgentsFile({
      provider: params.provider,
      workspacePath: params.workspacePath,
      workspaceIdentity: params.workspaceIdentity,
      overwrite: true,
    });
    if (revision.current === requestRevision) await refresh();
    return result;
  }, [
    current,
    status?.supported,
    loading,
    params.provider,
    params.workspaceIdentity,
    params.workspacePath,
    refresh,
    settingsSyncService,
  ]);

  return {
    provider: params.provider,
    error: current ? error : null,
    loading: params.enabled && (!current || loading),
    selected: current && !loading && selected,
    status: current ? status : null,
    copy,
    refresh,
    setSelected,
  };
}
