import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  SettingsSyncCategory,
  SettingsSyncDiscoveryResult,
  SettingsSyncImportMode,
  SettingsSyncSelection,
  SettingsSyncSourceScope,
} from "@lcode/shared";
import type { ISettingsSyncService } from "@lcode/services";
import { logger } from "@/logger.js";

export type ImportResourceCategory = Extract<
  SettingsSyncCategory,
  "skills" | "commands" | "plugins" | "mcpServers"
>;

interface ResourceSelectionKeyPayload {
  agent: string;
  category: ImportResourceCategory;
  sourceScope?: SettingsSyncSourceScope;
  resourcePath: string;
}

export function readExternalAgentResourceSelectionKey(
  key: string,
): ResourceSelectionKeyPayload | null {
  try {
    const payload = JSON.parse(key) as Partial<ResourceSelectionKeyPayload>;
    if (
      typeof payload.agent !== "string" ||
      typeof payload.category !== "string" ||
      typeof payload.resourcePath !== "string"
    ) {
      return null;
    }
    return {
      agent: payload.agent,
      category: payload.category as ImportResourceCategory,
      ...(payload.sourceScope ? { sourceScope: payload.sourceScope } : {}),
      resourcePath: payload.resourcePath,
    };
  } catch {
    return null;
  }
}

export function buildExternalAgentImportSelections(
  selectedKeys: string[],
  targetScope: SettingsSyncSourceScope,
  importMode: SettingsSyncImportMode,
): SettingsSyncSelection[] {
  const grouped = new Map<string, SettingsSyncSelection>();
  for (const key of selectedKeys) {
    const payload = readExternalAgentResourceSelectionKey(key);
    if (!payload) {
      continue;
    }
    const groupKey = JSON.stringify([payload.agent, payload.category, payload.sourceScope ?? null]);
    const selection = grouped.get(groupKey) ?? {
      agent: payload.agent as SettingsSyncSelection["agent"],
      category: payload.category as SettingsSyncSelection["category"],
      ...(payload.sourceScope ? { sourceScope: payload.sourceScope } : {}),
      targetScope,
      importMode,
      ...(payload.category === "skills"
        ? { skillPaths: [] }
        : payload.category === "commands"
          ? { commandPaths: [] }
          : payload.category === "plugins"
            ? { pluginPaths: [] }
            : { mcpServerPaths: [] }),
    };
    if (payload.category === "skills") {
      selection.skillPaths = [...(selection.skillPaths ?? []), payload.resourcePath];
    } else if (payload.category === "commands") {
      selection.commandPaths = [...(selection.commandPaths ?? []), payload.resourcePath];
    } else if (payload.category === "plugins") {
      selection.pluginPaths = [...(selection.pluginPaths ?? []), payload.resourcePath];
    } else {
      selection.mcpServerPaths = [...(selection.mcpServerPaths ?? []), payload.resourcePath];
    }
    grouped.set(groupKey, selection);
  }
  return [...grouped.values()];
}

export interface ExternalAgentImportCategoryState {
  activeScope: SettingsSyncSourceScope;
  discovery: SettingsSyncDiscoveryResult | null;
  error: string | null;
  expandedSourceKeys: string[];
  importMode: SettingsSyncImportMode;
  importTargetScope: SettingsSyncSourceScope;
  loading: boolean;
  selectedCount: number;
  selectedKeys: string[];
  selections: SettingsSyncSelection[];
  totalImportableCount: number;
  loadDiscovery: () => Promise<void>;
  invalidateDiscovery: () => void;
  setActiveSourceScope: (scope: SettingsSyncSourceScope) => void;
  setImportMode: (mode: SettingsSyncImportMode) => void;
  setImportTargetScope: (scope: SettingsSyncSourceScope) => void;
  setResourceSelection: (keys: string[], checked: boolean) => void;
  toggleExpanded: (key: string) => void;
  toggleSelection: (key: string) => void;
}

export function useExternalAgentImportCategoryState({
  category,
  enabled,
  settingsSyncService,
  workspaceIdentity,
  workspacePath,
}: {
  category: ImportResourceCategory;
  enabled: boolean;
  settingsSyncService: ISettingsSyncService;
  workspacePath: string | null | undefined;
  workspaceIdentity?: string;
}): ExternalAgentImportCategoryState {
  const [loading, setLoading] = useState(false);
  const [discovery, setDiscovery] = useState<SettingsSyncDiscoveryResult | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [expandedSourceKeys, setExpandedSourceKeys] = useState<string[]>([]);
  const [activeScope, setActiveScope] = useState<SettingsSyncSourceScope>("global");
  const [importTargetScope, setImportTargetScope] = useState<SettingsSyncSourceScope>("global");
  const [importMode, setImportMode] = useState<SettingsSyncImportMode>("symlink");
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const resetState = useCallback(() => {
    requestSeqRef.current += 1;
    setLoading(false);
    setDiscovery(null);
    setSelectedKeys([]);
    setExpandedSourceKeys([]);
    setError(null);
    setActiveScope("global");
    setImportTargetScope("global");
  }, []);

  // 修复依据：弹窗常驻挂载在设置页中，切换工作区/远端 Host 或关闭重开时不清空旧 discovery 与
  // selectedKeys，会把上一台主机的扫描结果和文件路径提交给新主机；这里在目标变化或关闭时彻底重置。
  useEffect(() => {
    resetState();
  }, [category, resetState, settingsSyncService, workspaceIdentity, workspacePath]);

  useEffect(() => {
    if (!enabled) {
      resetState();
    }
  }, [enabled, resetState]);

  const totalImportableCount = useMemo(
    () =>
      discovery?.agents.reduce(
        (sum, agent) =>
          sum +
          agent.categories.reduce((categorySum, item) => categorySum + item.importableCount, 0),
        0,
      ) ?? 0,
    [discovery],
  );

  const loadDiscovery = useCallback(async () => {
    const requestSeq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextDiscovery = await settingsSyncService.detect({
        workspacePath: workspacePath ?? undefined,
        workspaceIdentity,
        categories: [category],
        intent: "manualImport",
      });
      if (requestSeq !== requestSeqRef.current) return;
      setDiscovery(nextDiscovery);
      setSelectedKeys([]);
      setExpandedSourceKeys([]);
      setActiveScope("global");
      setImportTargetScope("global");
    } catch (loadError) {
      if (requestSeq !== requestSeqRef.current) return;
      const message = loadError instanceof Error ? loadError.message : String(loadError);
      logger.error("[ExternalAgentImportDialog] scan failed", { category, error: message });
      setError(message);
      setDiscovery({ agents: [] });
      setSelectedKeys([]);
    } finally {
      if (requestSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [category, settingsSyncService, workspaceIdentity, workspacePath]);

  useEffect(() => {
    if (!enabled || discovery || loading) {
      return;
    }
    void loadDiscovery();
  }, [discovery, enabled, loadDiscovery, loading]);

  const toggleSelection = useCallback((key: string) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return [...next];
    });
  }, []);

  const setResourceSelection = useCallback((keys: string[], checked: boolean) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (checked) next.add(key);
        else next.delete(key);
      }
      return [...next];
    });
  }, []);

  const toggleExpanded = useCallback((key: string) => {
    setExpandedSourceKeys((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
  }, []);

  const setActiveSourceScope = useCallback((nextScope: SettingsSyncSourceScope) => {
    setActiveScope(nextScope);
    setImportTargetScope(nextScope);
  }, []);

  const selections = useMemo(
    () => buildExternalAgentImportSelections(selectedKeys, importTargetScope, importMode),
    [importMode, importTargetScope, selectedKeys],
  );

  return {
    activeScope,
    discovery,
    error,
    expandedSourceKeys,
    importMode,
    importTargetScope,
    loading,
    selectedCount: selectedKeys.length,
    selectedKeys,
    selections,
    totalImportableCount,
    loadDiscovery,
    invalidateDiscovery: resetState,
    setActiveSourceScope,
    setImportMode,
    setImportTargetScope,
    setResourceSelection,
    toggleExpanded,
    toggleSelection,
  };
}
