import { createContext } from "react";
import {
  resolveDraftExecutionDefault,
  resolveProjectExecutionPolicy,
  resolveSessionExecutionPreference,
  type AppSettings,
  type DraftExecutionAvailability,
  type DraftExecutionLocation,
  type GitRepositorySummary,
} from "@lcode/shared";
import {
  draftExecutionKey,
  type DraftExecutionSelection,
} from "@/features/worktree/store/draftExecutionStore.js";
import { useDraftExecutionSets } from "./useDraftExecutionSets.js";
import { useWorktreeCapabilities } from "./useWorktreeCapabilities.js";

export function useDraftExecutionResolution({
  workspacePath,
  workspaceIdentity,
  projectId,
  gitSummary,
  enabled,
  settings,
  settingsLoading,
  selection,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string;
  gitSummary?: GitRepositorySummary | null;
  enabled: boolean;
  settings: AppSettings | null;
  settingsLoading: boolean;
  selection?: DraftExecutionSelection;
}) {
  const { effective, projectPreference } = resolveSessionExecutionPreference(settings ?? {}, {
    workspacePath,
    workspaceIdentity,
  });
  const hasConfiguredPreference =
    effective.kind !== "legacy" ||
    Boolean(
      settings?.projectExecutionPreferences?.[workspaceIdentity?.trim() || workspacePath]
        ?.executionPreference,
    );
  const summary = gitSummary?.workspacePath === workspacePath ? gitSummary : undefined;
  const unknown = gitSummary === null ? "error" : "loading";
  const gitAvailable = summary?.isGitAvailable === true;
  const repository = gitAvailable && summary.isRepository;
  const sets = useDraftExecutionSets(
    workspacePath,
    workspaceIdentity,
    enabled && gitAvailable,
    projectId,
  );
  const capability = useWorktreeCapabilities(
    workspacePath,
    workspaceIdentity,
    summary?.branchName ?? summary?.headRefType,
    enabled && repository,
    projectId,
  );
  const worktreeSupported = Boolean(
    repository &&
    !capability.loading &&
    capability.capabilities?.supported &&
    capability.capabilities.create,
  );
  const availability: Record<"executionSet" | "worktree", DraftExecutionAvailability> = {
    executionSet: !summary
      ? unknown
      : !gitAvailable
        ? "unavailable"
        : sets.loading
          ? "loading"
          : sets.error || sets.capabilityError
            ? "error"
            : sets.ready.length
              ? "ready"
              : "unavailable",
    worktree: !summary
      ? unknown
      : !repository
        ? "unavailable"
        : capability.loading
          ? "loading"
          : capability.error
            ? "error"
            : worktreeSupported
              ? "ready"
              : "unavailable",
  };
  const explicitMode: DraftExecutionLocation | undefined = selection?.executionSetId
    ? "executionSet"
    : selection?.existingBinding || selection?.newWorktree
      ? "worktree"
      : selection?.mode;
  const preference = explicitMode ? { kind: "fixed" as const, mode: explicitMode } : effective;
  // 旧默认值绕过能力校验，会把看不到工作树入口的普通草稿送入 Git 准备。
  const checkedPreference =
    preference.kind === "legacy" ? { kind: "fixed" as const, mode: preference.mode } : preference;
  const chosen = resolveDraftExecutionDefault(checkedPreference, availability);
  // 首读、切换与连接失败都可能暂时缺少快照，不能把隔离执行的草稿提前发到源目录。
  const sourceOnly =
    !explicitMode &&
    availability.executionSet === "unavailable" &&
    availability.worktree === "unavailable";
  const decision =
    !enabled || sourceOnly
      ? { mode: "local" as const, status: "ready" as const }
      : explicitMode && (selection?.frozen || (selection?.existingBinding && repository))
        ? { mode: explicitMode, status: "ready" as const }
        : settingsLoading
          ? { mode: explicitMode ?? "local", status: "loading" as const }
          : chosen;
  const selectedSetId = selection?.executionSetId;
  const executionSetId =
    decision.mode === "executionSet"
      ? (selectedSetId ?? (decision.status === "ready" ? sets.ready[0]?.id : undefined))
      : undefined;
  const status =
    selectedSetId &&
    !selection?.frozen &&
    decision.status === "ready" &&
    !sets.ready.some((snapshot) => snapshot.id === selectedSetId)
      ? "unavailable"
      : decision.status;
  const source = explicitMode
    ? "session"
    : projectPreference.kind !== "inherit"
      ? "project"
      : "global";
  const policy = resolveProjectExecutionPolicy(
    settings ?? {},
    { workspacePath, workspaceIdentity },
    decision.mode === "local" ? "local" : "worktree",
  );
  const creatingSet =
    decision.mode === "worktree" && capability.collaboration && !selection?.existingBinding;
  // 工作集 V1 仅支持本机。沿用未提交草稿中的单次选择，避免首次发送后才被 CLI 拒绝。
  const environmentPolicy =
    creatingSet && selection?.localEnvironmentForNewSet ? "local" : policy.environmentPolicy;
  const needsLocalEnvironment =
    status === "ready" &&
    enabled &&
    creatingSet &&
    environmentPolicy === "managed" &&
    !selection?.frozen;
  return {
    draftScope: draftExecutionKey(workspaceIdentity?.trim() || workspacePath, projectId),
    mode: decision.mode,
    status: needsLocalEnvironment ? ("unavailable" as const) : status,
    policy,
    environmentPolicy,
    needsLocalEnvironment,
    source,
    executionSetId,
    worktreeSupported,
    repository,
    sets,
    capability,
    hasConfiguredPreference,
  };
}

/** SessionPane 解析一次，输入框与首次发送读取同一个决定。 */
export const DraftExecutionResolutionContext = createContext<ReturnType<
  typeof useDraftExecutionResolution
> | null>(null);
