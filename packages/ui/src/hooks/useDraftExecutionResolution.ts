import { createContext } from "react";
import {
  resolveDraftExecutionDefault,
  resolveSessionExecutionPreference,
  type AppSettings,
  type DraftExecutionAvailability,
  type DraftExecutionLocation,
} from "@lcode/shared";
import { draftExecutionKey, type DraftExecutionSelection } from "@/store/draftExecutionStore.js";
import { useDraftExecutionSets } from "./useDraftExecutionSets.js";
import { useWorktreeCapabilities } from "./useWorktreeCapabilities.js";

export function useDraftExecutionResolution({
  workspacePath,
  workspaceIdentity,
  projectId,
  head,
  enabled,
  settings,
  settingsLoading,
  selection,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string;
  head?: string;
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
  const sets = useDraftExecutionSets(workspacePath, workspaceIdentity, enabled, projectId);
  const capability = useWorktreeCapabilities(
    workspacePath,
    workspaceIdentity,
    head,
    enabled,
    projectId,
  );
  const worktreeSupported = Boolean(
    capability.capabilities?.supported && capability.capabilities.create,
  );
  const availability: Record<"executionSet" | "worktree", DraftExecutionAvailability> = {
    executionSet: sets.loading
      ? "loading"
      : sets.error || sets.capabilityError
        ? "error"
        : sets.ready.length
          ? "ready"
          : "unavailable",
    worktree: capability.loading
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
      : selection?.frozen || hasConfiguredPreference
        ? selection?.mode
        : undefined;
  const decision = !enabled
    ? { mode: "local" as const, status: "ready" as const }
    : explicitMode && (selection?.frozen || selection?.existingBinding)
      ? { mode: explicitMode, status: "ready" as const }
      : settingsLoading
        ? { mode: explicitMode ?? "local", status: "loading" as const }
        : resolveDraftExecutionDefault(
            explicitMode
              ? effective.kind === "legacy" && explicitMode !== "executionSet"
                ? { kind: "legacy", mode: explicitMode }
                : { kind: "fixed", mode: explicitMode }
              : effective,
            availability,
          );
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
  return {
    draftScope: draftExecutionKey(workspaceIdentity?.trim() || workspacePath, projectId),
    mode: decision.mode,
    status,
    source,
    executionSetId,
    worktreeSupported,
    sets,
    capability,
    hasConfiguredPreference,
  };
}

/** SessionPane 解析一次，输入框与首次发送读取同一个决定。 */
export const DraftExecutionResolutionContext = createContext<ReturnType<
  typeof useDraftExecutionResolution
> | null>(null);
