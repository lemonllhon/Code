import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LCodeImportSessionsResult, LCodeImportableSessionCandidate } from "@lcode/shared";
import { useSessionMigrationSource } from "@/hooks/useSessionMigrationSource.js";
import { logger } from "@/logger.js";
import { useLCodeTaskService } from "@/hooks/useLCodeTaskService.js";
import { useTabStoreApi } from "@/store/TabStoreProvider.js";
import { invalidateTaskQueryCacheByScopes } from "@/store/taskQueryCacheStore.js";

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
    ...params,
    operation,
    revision,
    resetCandidates,
    setScanError,
  });
  const { provider, exportFile, targetWorkspacePath, isReadingFile } = source;

  const workspaceFilterMode = useMemo(
    () => normalizeWorkspaceFilterMode(workspaceFilterModeState, params.workspacePath),
    [workspaceFilterModeState, params.workspacePath],
  );

  const effectiveWorkspacePath = useMemo(
    () =>
      provider === "chatgpt"
        ? targetWorkspacePath.trim() || undefined
        : workspaceFilterMode === "current"
          ? (params.workspacePath ?? undefined)
          : undefined,
    [provider, targetWorkspacePath, workspaceFilterMode, params.workspacePath],
  );
  const effectiveWorkspaceIdentity = useMemo(
    () =>
      effectiveWorkspacePath === params.workspacePath
        ? params.workspaceIdentity?.trim() || undefined
        : undefined,
    [params.workspaceIdentity, params.workspacePath, effectiveWorkspacePath],
  );

  const supportState = useMemo<SessionMigrationSupportState>(() => {
    // 原生历史读取当前设备，文件导入复用同一 Host；手机仅恢复已导入的会话。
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
        ...(provider === "chatgpt" ? { chatgptJson: exportFile?.json } : {}),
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
    exportFile,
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
          ...(provider === "chatgpt" ? { chatgptJson: exportFile?.json } : {}),
          workspacePath: effectiveWorkspacePath,
          ...(effectiveWorkspaceIdentity ? { workspaceIdentity: effectiveWorkspaceIdentity } : {}),
          sessionIds,
        });
        if (revision.current !== requestRevision) return result;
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
          const importedWorkspacePaths = new Set(result.imported.map((item) => item.workspacePath));
          // Claude 导入之前通过 bumpTaskListVersion 让各处任务列表整轮重查，
          // 但这里真正需要的只是把受影响 workspace 的查询结果失效并重新拉取。
          // 改成局部失效后，仍然能让新导入任务出现在侧边栏，同时避免把无关 workspace 一起带着刷新。
          const importedWorkspaceScopes = result.imported.map((item) => ({
            workspacePath: item.workspacePath,
            workspaceIdentity: effectiveWorkspaceIdentity,
          }));
          for (const workspacePath of importedWorkspacePaths) {
            tabStoreApi
              .getState()
              .ensureWorkspaceTab(workspacePath, { workspaceIdentity: effectiveWorkspaceIdentity });
          }
          invalidateTaskQueryCacheByScopes(importedWorkspaceScopes);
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
      exportFile,
      effectiveWorkspaceIdentity,
      effectiveWorkspacePath,
      supportState.supported,
      tabStoreApi,
    ],
  );

  const importSelectedSessions = useCallback(async () => {
    return importSessions(selectedSessionIds);
  }, [importSessions, selectedSessionIds]);

  return {
    ...source,
    exportFileName: exportFile?.name,
    isBusy: isScanning || isImporting || isReadingFile,
    canScan:
      supportState.supported &&
      (provider !== "chatgpt" || Boolean(exportFile && effectiveWorkspacePath)),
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
