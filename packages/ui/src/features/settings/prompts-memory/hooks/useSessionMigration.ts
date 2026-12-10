import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LCodeImportSessionsResult, LCodeImportableSessionCandidate } from "@lcode/shared";
import { useSessionMigrationSource } from "./useSessionMigrationSource.js";
import { logger } from "@/shared/lib/logger.js";
import { useLCodeTaskService } from "@/shared/hooks/useLCodeTaskService.js";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { invalidateTaskQueryCacheByScopes } from "@/features/sidebar/store/taskQueryCacheStore.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";

export type SessionMigrationRange = "all" | "7d" | "30d" | "90d";
type SessionMigrationWorkspaceFilterMode = "all" | "current";

const DEFAULT_LIMIT = 100;
const MAX_SCAN_LIMIT = 500;
export const UNLIMITED_SCAN_LIMIT_INPUT = "unlimited";

const RANGE_TO_DURATION_MS: Record<Exclude<SessionMigrationRange, "all">, number> = {
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  "90d": 90 * 24 * 60 * 60 * 1000,
};

function resolveModifiedSince(range: SessionMigrationRange): number | undefined {
  if (range === "all") {
    return undefined;
  }

  return Date.now() - RANGE_TO_DURATION_MS[range];
}

function resolveMigrationScanLimit(limitInput: string): number | undefined {
  if (limitInput === UNLIMITED_SCAN_LIMIT_INPUT) {
    return undefined;
  }

  const parsed = Number.parseInt(limitInput.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }

  return Math.min(parsed, MAX_SCAN_LIMIT);
}

export interface SessionMigrationSupportState {
  supported: boolean;
  reason?: "desktopOnly";
}

function normalizeWorkspaceFilterMode(
  mode: SessionMigrationWorkspaceFilterMode,
  workspacePath: string | null,
): SessionMigrationWorkspaceFilterMode {
  if (mode === "current" && !workspacePath) {
    return "all";
  }

  return mode;
}

export function useSessionMigration(params: {
  workspacePath: string | null;
  workspaceIdentity?: string;
  isDesktop?: boolean;
}) {
  const lcodeTaskService = useLCodeTaskService(
    params.workspacePath ?? undefined,
    undefined,
    params.workspaceIdentity,
  );
  const tabStoreApi = useTabStoreApi();
  const baseServices = useBaseWorkspaceServices();
  const { refresh: refreshSettings } = useSettings(baseServices);
  const [workspaceFilterModeState, setWorkspaceFilterModeState] =
    useState<SessionMigrationWorkspaceFilterMode>("all");
  const [range, setRange] = useState<SessionMigrationRange>("30d");
  const [limitInput, setLimitInput] = useState(String(DEFAULT_LIMIT));
  const [candidates, setCandidates] = useState<LCodeImportableSessionCandidate[]>([]);
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [scanError, setScanError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [lastImportResult, setLastImportResult] = useState<LCodeImportSessionsResult | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const revision = useRef(0);
  const operation = useRef(false);
  const resetCandidates = useCallback(() => {
    revision.current += 1;
    setCandidates([]);
    setSelectedSessionIds([]);
    setLastImportResult(null);
    setScanError(null);
    setImportError(null);
  }, []);
  useEffect(() => {
    resetCandidates();
  }, [lcodeTaskService, params.workspacePath, params.workspaceIdentity, resetCandidates]);
  useEffect(
    () => () => {
      revision.current += 1;
    },
    [],
  );
  const source = useSessionMigrationSource({
    operation,
    resetCandidates,
  });
  const { provider, includeArchived } = source;

  const workspaceFilterMode = useMemo(
    () => normalizeWorkspaceFilterMode(workspaceFilterModeState, params.workspacePath),
    [workspaceFilterModeState, params.workspacePath],
  );

  const effectiveWorkspacePath =
    workspaceFilterMode === "current" ? (params.workspacePath ?? undefined) : undefined;
  const effectiveWorkspaceIdentity = useMemo(
    () =>
      effectiveWorkspacePath === params.workspacePath
        ? params.workspaceIdentity?.trim() || undefined
        : undefined,
    [params.workspaceIdentity, params.workspacePath, effectiveWorkspacePath],
  );

  const supportState = useMemo<SessionMigrationSupportState>(() => {
    // 原生历史读取当前设备并复用同一 Host；手机仅恢复已导入的会话。
    if (!params.isDesktop) {
      return {
        supported: false,
        reason: "desktopOnly",
      };
    }

    return {
      supported: true,
    };
  }, [params.isDesktop]);

  const scanLimit = useMemo(() => resolveMigrationScanLimit(limitInput), [limitInput]);

  const setWorkspaceFilterMode = useCallback(
    (mode: SessionMigrationWorkspaceFilterMode) => {
      resetCandidates();
      setWorkspaceFilterModeState(normalizeWorkspaceFilterMode(mode, params.workspacePath));
    },
    [params.workspacePath, resetCandidates],
  );

  const toggleSessionSelection = useCallback((sessionId: string) => {
    setSelectedSessionIds((previous) => {
      if (previous.includes(sessionId)) {
        return previous.filter((current) => current !== sessionId);
      }

      return [...previous, sessionId];
    });
  }, []);

  const selectAllSessions = useCallback(() => {
    setSelectedSessionIds(candidates.map((candidate) => candidate.sessionId));
  }, [candidates]);

  const clearSelectedSessions = useCallback(() => {
    setSelectedSessionIds([]);
  }, []);

  const scan = useCallback(async () => {
    if (!supportState.supported || operation.current) {
      return;
    }

    operation.current = true;
    const requestRevision = ++revision.current;
    setIsScanning(true);
    setScanError(null);

    try {
      logger.info(
        `[Migration] 开始扫描 外部历史 workspaceFilter=${effectiveWorkspacePath ?? "all"} range=${range} limit=${scanLimit ?? "unlimited"}`,
      );
      const nextCandidates = await lcodeTaskService.scanImportableSessions({
        provider,
        ...(provider === "codex" ? { includeArchived } : {}),
        workspacePath: effectiveWorkspacePath,
        ...(effectiveWorkspaceIdentity ? { workspaceIdentity: effectiveWorkspaceIdentity } : {}),
        modifiedSince: resolveModifiedSince(range),
        ...(scanLimit === undefined ? {} : { limit: scanLimit }),
      });
      if (revision.current !== requestRevision) return;
      setCandidates(nextCandidates);
      // 关键业务逻辑：重扫后只保留仍然可见的勾选项。
      // 这样用户调筛选条件或刷新结果时，不会把已经不在当前列表里的旧 session 混进导入请求。
      setSelectedSessionIds((previous) =>
        previous.filter((sessionId) =>
          nextCandidates.some((candidate) => candidate.sessionId === sessionId),
        ),
      );
      logger.info(
        `[Migration] 外部历史扫描完成 workspaceFilter=${effectiveWorkspacePath ?? "all"} count=${nextCandidates.length}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("[Migration] 扫描 外部历史失败", error);
      if (revision.current === requestRevision) setScanError(message);
    } finally {
      operation.current = false;
      setIsScanning(false);
    }
  }, [
    lcodeTaskService,
    provider,
    includeArchived,
    effectiveWorkspaceIdentity,
    effectiveWorkspacePath,
    range,
    scanLimit,
    supportState.supported,
  ]);

  const importSessions = useCallback(
    async (sessionIds: string[]) => {
      if (!supportState.supported || sessionIds.length === 0 || operation.current) {
        return null;
      }

      operation.current = true;
      const requestRevision = revision.current;
      setIsImporting(true);
      setImportError(null);

      try {
        logger.info(
          `[Migration] 开始导入 外部历史 workspaceFilter=${effectiveWorkspacePath ?? "all"} selected=${sessionIds.length}`,
        );
        const result = await lcodeTaskService.importSessions({
          provider,
          ...(provider === "codex" ? { includeArchived } : {}),
          workspacePath: effectiveWorkspacePath,
          ...(effectiveWorkspaceIdentity ? { workspaceIdentity: effectiveWorkspaceIdentity } : {}),
          sessionIds,
        });
        if (revision.current !== requestRevision) return result;
        // 项目必须已进入设置快照再刷新侧栏；仅 ensure 原 cwd tab 会丢失多目录项目关系。
        if (result.imported.some((item) => item.project)) {
          await refreshSettings({ afterPending: true, throwOnError: true });
          if (revision.current !== requestRevision) return result;
        }
        setLastImportResult(result);
        const handledSessionIds = new Set([
          ...result.imported.map((item) => item.sessionId),
          ...result.skipped.map((item) => item.sessionId),
          ...result.failed.map((item) => item.sessionId),
        ]);
        setSelectedSessionIds((previous) =>
          previous.filter((sessionId) => !handledSessionIds.has(sessionId)),
        );
        if (result.imported.length > 0) {
          // 当前侧栏读 Controller 的查询版本；仅失效旧缓存不会触发它重读，造成成功后侧栏仍为空。
          const importedWorkspaceScopes = result.imported.map((item) => ({
            workspacePath: item.workspacePath,
            workspaceIdentity: item.project
              ? item.workspaceIdentity
              : (item.workspaceIdentity ?? effectiveWorkspaceIdentity),
          }));
          for (const [index, item] of result.imported.entries()) {
            tabStoreApi.getState().ensureWorkspaceTab(item.workspacePath, {
              workspaceIdentity: importedWorkspaceScopes[index]?.workspaceIdentity,
              ...(item.project
                ? { localProjectId: item.project.id, workspacePurpose: "project" as const }
                : {}),
            });
          }
          invalidateTaskQueryCacheByScopes(importedWorkspaceScopes);
          for (const scope of new Map(
            importedWorkspaceScopes.map((scope) => [
              scope.workspaceIdentity?.trim() || scope.workspacePath,
              scope,
            ]),
          ).values()) {
            useLCodeSessionStore
              .getState()
              .bumpTaskListVersion(scope.workspacePath, scope.workspaceIdentity);
          }
        }
        logger.info(
          `[Migration] 外部历史导入完成 workspaceFilter=${effectiveWorkspacePath ?? "all"} imported=${result.imported.length} skipped=${result.skipped.length} failed=${result.failed.length}`,
        );
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.error("[Migration] 导入 外部历史失败", error);
        if (revision.current === requestRevision) setImportError(message);
        return null;
      } finally {
        operation.current = false;
        setIsImporting(false);
      }
    },
    [
      lcodeTaskService,
      provider,
      includeArchived,
      effectiveWorkspaceIdentity,
      effectiveWorkspacePath,
      supportState.supported,
      tabStoreApi,
      refreshSettings,
    ],
  );

  const importSelectedSessions = useCallback(async () => {
    return importSessions(selectedSessionIds);
  }, [importSessions, selectedSessionIds]);

  return {
    ...source,
    isBusy: isScanning || isImporting,
    canScan: supportState.supported,
    supportState,
    workspaceFilterMode,
    setWorkspaceFilterMode,
    hasCurrentWorkspaceFilter: params.workspacePath !== null,
    range,
    setRange,
    limitInput,
    setLimitInput,
    scanLimit,
    candidates,
    selectedSessionIds,
    selectedCount: selectedSessionIds.length,
    scanError,
    importError,
    lastImportResult,
    isScanning,
    isImporting,
    scan,
    importSessions,
    importSelectedSessions,
    toggleSessionSelection,
    selectAllSessions,
    clearSelectedSessions,
  };
}
