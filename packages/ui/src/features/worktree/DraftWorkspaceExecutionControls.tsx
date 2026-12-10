import { useContext, useState } from "react";
import type { GitRepositorySummary } from "@lcode/shared";
import { GitBranchSwitcher } from "@/features/git/branch-switcher/GitBranchSwitcher.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import {
  DraftExecutionResolutionContext,
  useDraftExecutionResolution,
} from "@/features/worktree/hooks/useDraftExecutionResolution.js";
import { useProjectWorktrees } from "@/features/worktree/hooks/useProjectWorktrees.js";
import { useDraftBranchLocation } from "@/features/worktree/hooks/useDraftBranchLocation.js";
import { useDraftWorktreeSelection } from "@/features/worktree/hooks/useDraftWorktreeSelection.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SelectGroup,
  SelectLabel,
} from "@/components/ui/select.js";
import { DraftExecutionSettingsPopover } from "./DraftExecutionSettingsPopover.js";
import { WorktreeBaseBranchPicker } from "./WorktreeBaseBranchPicker.js";
import { CollaborationBasePicker } from "./CollaborationBasePicker.js";
import { DraftExecutionSetPicker } from "./DraftExecutionSetPicker.js";

interface DraftExecutionControlsProps {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  gitSummary?: GitRepositorySummary | null;
  dirtyFileCount: number;
  onRefreshGit: () => void;
}

export function DraftWorkspaceExecutionControls(props: DraftExecutionControlsProps) {
  const resolution = useContext(DraftExecutionResolutionContext);
  return resolution ? (
    <DraftExecutionControls {...props} resolution={resolution} />
  ) : (
    <StandaloneDraftExecutionControls {...props} />
  );
}

function StandaloneDraftExecutionControls(props: DraftExecutionControlsProps) {
  const { settings, loading } = useSettings();
  const scope = props.workspaceIdentity?.trim() || props.workspacePath;
  const selection = useDraftExecutionStore((store) => store.drafts[scope]);
  const resolution = useDraftExecutionResolution({
    ...props,
    enabled: true,
    settings,
    settingsLoading: loading,
    selection,
  });
  return <DraftExecutionControls {...props} resolution={resolution} />;
}

function DraftExecutionControls({
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  gitSummary,
  dirtyFileCount,
  onRefreshGit,
  resolution,
}: DraftExecutionControlsProps & { resolution: ReturnType<typeof useDraftExecutionResolution> }) {
  const { intl } = useLCodeIntl();
  const scope = resolution.draftScope;
  const selection = useDraftExecutionStore((store) => store.drafts[scope]);
  const choose = useDraftExecutionStore((store) => store.choose);
  const [modeOpen, setModeOpen] = useState(false);
  const { sets, capability, executionSetId, worktreeSupported: supportedRepository } = resolution;
  const existing = useProjectWorktrees(
    workspacePath,
    workspaceIdentity,
    resolution.repository && (modeOpen || Boolean(selection?.existingBinding)),
  );
  const selectedBranch =
    existing.bindings.find((binding) => binding.id === selection?.existingBinding?.bindingId)
      ?.branch ?? selection?.worktreeLabel;
  const reuse = useDraftWorktreeSelection(workspacePath, workspaceIdentity, scope);
  const draftBranch = useDraftBranchLocation(
    resolution,
    workspaceIdentity?.trim() || workspacePath,
    reuse.selectOccupiedBranch,
  );
  const reusable = existing.bindings.filter(reuse.selectable);
  const { loading, update } = useSettings();
  const [savingMode, setSavingMode] = useState(false);
  const [modeError, setModeError] = useState<{ scope: string; message: string } | null>(null);
  const saveMode = async (mode: "local" | "worktree" | "executionSet") => {
    if (savingMode || selection?.frozen || selection?.requestId) return;
    if (mode === "executionSet") {
      const target = sets.ready.find((snapshot) => snapshot.id === executionSetId) ?? sets.ready[0];
      if (target) selectSet(target.id);
      return;
    }
    setModeError(null);
    // 新配置下的手动改选只覆盖此草稿。尚未启用新规则的旧项目沿用原保存行为。
    if (resolution.hasConfiguredPreference) {
      draftBranch.applyChoice(mode);
      return;
    }
    setSavingMode(true);
    try {
      await update({
        projectExecutionPreferences: {
          [workspaceIdentity?.trim() || workspacePath]: { executionMode: mode },
        },
      });
      draftBranch.applyChoice(mode);
    } catch (reason) {
      setModeError({ scope, message: getErrorMessage(reason) });
    } finally {
      setSavingMode(false);
    }
  };
  const selectSet = (executionSetId: string) => {
    if (savingMode || !sets.ready.some((snapshot) => snapshot.id === executionSetId)) return;
    setModeError(null);
    draftBranch.applyChoice("worktree", executionSetId);
  };
  const pending = Boolean(selection?.requestId);
  // 中文依据：侧栏预选工作集只是草稿默认值，首次发送冻结后才禁止切换执行位置。
  const frozen = pending || selection?.frozen;
  // 复用工作树仍属于用户选择的“源目录 + 分支”；existingBinding 继续决定首次发送的真实执行目录。
  const worktree = !selection?.existingBinding && resolution.mode === "worktree";
  const reuseBase = selection?.reuseBaseBranch;
  const displayMode = selection?.existingBinding ? "local" : resolution.mode;
  const modeLabel =
    resolution.status === "ready" || frozen
      ? `worktree.mode.${displayMode}`
      : "worktree.executionMode";
  const checkingLocation = resolution.status === "loading";
  const checkingLabel = intl.formatMessage({ id: "worktree.priority.loading" });
  const checkingWorkset = checkingLocation && displayMode === "executionSet";
  const setError =
    sets.error ?? (resolution.mode === "executionSet" ? sets.capabilityError : undefined);
  // 未知不等于不支持；以能力 owner 的明确结果显示提示，避免初次读取误报和按钮跳动。
  // 修复依据：优先透出能力探测给出的具体原因（如跨设备项目、子模块或旧版 Git），缺省再回退通用文案。
  const capabilityMessage = !capability.loading
    ? (capability.error ??
      (capability.capabilities &&
      (capability.capabilities.supported === false || capability.capabilities.create === false)
        ? capability.capabilities.reason || intl.formatMessage({ id: "worktree.unavailable" })
        : undefined))
    : undefined;
  // 只有源目录时无需菜单。显式选择失效的草稿仍允许用户主动改回源目录。
  const showMode =
    supportedRepository ||
    sets.ready.length > 0 ||
    (!frozen && resolution.mode !== "local" && resolution.status !== "ready");
  return (
    <div
      className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1"
      data-testid="draft-execution-controls"
      aria-busy={checkingLocation}
    >
      <div
        // 源目录的分支入口空间不足时可换行；检查提示和工作集名称留在同行。
        className={`flex min-w-0 flex-1 items-center gap-2 ${!checkingLocation ? "flex-wrap gap-y-1" : ""}`}
        data-testid="draft-execution-location"
      >
        {showMode && (
          <Select
            value={
              selection?.existingBinding
                ? `binding:${selection.existingBinding.bindingId}`
                : displayMode
            }
            onOpenChange={setModeOpen}
            disabled={frozen || loading || savingMode}
            onValueChange={(mode) => {
              if (mode.startsWith("binding:")) {
                setModeError(null);
                void reuse
                  .selectExistingById(mode.slice(8))
                  .catch((reason) => setModeError({ scope, message: getErrorMessage(reason) }));
              } else void saveMode(mode as "local" | "worktree" | "executionSet");
            }}
          >
            <SelectTrigger
              data-testid="draft-execution-mode"
              aria-label={intl.formatMessage({ id: "worktree.executionMode" })}
              className="h-7 w-auto shrink-0 gap-1 border-0 bg-transparent px-1 text-ui-sm"
            >
              <SelectValue>{intl.formatMessage({ id: modeLabel })}</SelectValue>
            </SelectTrigger>
            {/* 选中项对齐会覆盖按钮并改变弹出方向；显式锚定上方，与项目/分支菜单一致。 */}
            <SelectContent
              position="popper"
              side="top"
              align="start"
              sideOffset={8}
              collisionPadding={12}
              className="max-w-[calc(100vw-2rem)]"
            >
              <div className="max-w-72 space-y-1 px-2 py-1.5 text-ui-sm text-foreground-subtle">
                <p data-testid="draft-execution-mode-source">
                  {intl.formatMessage({
                    id:
                      selection?.existingBinding ||
                      selection?.executionSetId ||
                      (resolution.source === "session" && resolution.hasConfiguredPreference)
                        ? "worktree.flex.currentDraft"
                        : `worktree.draftModeSource.${resolution.source === "session" ? "project" : resolution.source}`,
                  })}
                </p>
              </div>
              <SelectItem value="local">
                {intl.formatMessage({ id: "worktree.mode.local" })}
              </SelectItem>
              {supportedRepository && (
                <SelectItem value="worktree">
                  {intl.formatMessage({ id: "worktree.mode.worktree" })}
                </SelectItem>
              )}
              {/* 中文依据：没有可复用工作集时应隐藏入口，不能把缺少资源呈现成灰色操作或空说明。 */}
              {reusable.length ? (
                <SelectGroup>
                  <SelectLabel>
                    {intl.formatMessage({ id: "worktree.flex.existingWorktrees" })}
                  </SelectLabel>
                  {reusable.map((binding) => (
                    <SelectItem
                      key={binding.id}
                      value={`binding:${binding.id}`}
                      title={binding.checkoutPath}
                    >
                      {binding.branch}
                      {binding.displayName ? ` · ${binding.displayName}` : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
              {!sets.loading && sets.ready.length > 0 ? (
                <SelectItem value="executionSet">
                  {intl.formatMessage({ id: "worktree.mode.executionSet" })}
                </SelectItem>
              ) : null}
            </SelectContent>
          </Select>
        )}
        {executionSetId &&
        !selection?.reuseExecutionSetBase &&
        (sets.ready.length > 0 || frozen) ? (
          <DraftExecutionSetPicker
            id={executionSetId}
            snapshots={sets.snapshots}
            ready={sets.ready}
            disabled={Boolean(frozen) || sets.loading || savingMode}
            onSelect={selectSet}
          />
        ) : checkingLocation ? (
          // 检查提示和就绪后的工作集共用一个位置，避免整行提示挤开项目菜单和输入框。
          <span
            role="status"
            title={checkingLabel}
            className="flex h-7 min-w-0 max-w-64 items-center px-1 text-ui-sm text-foreground-subtle"
          >
            <span className="truncate">{checkingLabel}</span>
          </span>
        ) : (worktree || selection?.reuseExecutionSetBase) && capability.collaboration ? (
          <CollaborationBasePicker
            draftScope={scope}
            readySets={sets.ready}
            repositories={capability.repositories ?? []}
            baseRefs={selection?.baseRefs}
            branchNames={selection?.branchNames}
            frozen={Boolean(frozen)}
            supported={Boolean(supportedRepository)}
            remoteSessionId={workspaceRemoteSessionId}
            onChoose={(baseRefs) => choose(scope, { baseRefs })}
            onChooseBranchNames={(branchNames) => choose(scope, { branchNames })}
            onRefreshGit={onRefreshGit}
          />
        ) : (worktree || reuseBase) && supportedRepository ? (
          <WorktreeBaseBranchPicker
            key={scope}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            workspaceRemoteSessionId={workspaceRemoteSessionId}
            baseRef={reuseBase ?? selection?.baseRef}
            branchName={selection?.branchName}
            currentBranchName={gitSummary?.branchName ?? null}
            frozen={Boolean(frozen)}
            supported={supportedRepository}
            onChoose={(baseRef) => {
              if (reuseBase) draftBranch.chooseIsolatedBranch(baseRef);
              else choose(scope, { baseRef });
            }}
            onChooseBranchName={(branchName) => choose(scope, { branchName })}
            onReuse={reuse.selectExistingBranch}
            reuseSelected={Boolean(reuseBase)}
            onStopReuse={() => draftBranch.chooseIsolatedBranch(reuseBase)}
            onRefreshGit={onRefreshGit}
          />
        ) : displayMode === "local" && resolution.repository && gitSummary ? (
          <GitBranchSwitcher
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            workspaceRemoteSessionId={workspaceRemoteSessionId}
            gitSummary={gitSummary}
            dirtyFileCount={dirtyFileCount}
            onRefreshGit={onRefreshGit}
            selectedBranchName={selection?.existingBinding ? selectedBranch : undefined}
            onSelectOccupiedBranch={draftBranch.selectOccupiedBranch}
            onSelectCurrentBranch={draftBranch.clearExistingBinding}
            disabled={Boolean(frozen) || savingMode}
            className="min-w-14 px-0 pt-0"
            triggerClassName="min-w-0 max-w-full"
            popoverClassName="w-80 max-w-[calc(100vw-2rem)]"
            branchListClassName="max-h-64"
          />
        ) : null}
        {selection?.existingBinding || executionSetId || worktree ? (
          <span
            data-testid="draft-checkout-intent"
            className="pointer-events-none min-w-0 text-ui-sm text-foreground-subtle"
          >
            {intl.formatMessage({
              id: executionSetId
                ? "worktree.flex.reuseExecutionSet"
                : selection?.existingBinding
                  ? "worktree.flex.reuseCheckout"
                  : "worktree.flex.createFromBranch",
            })}
          </span>
        ) : null}
      </div>
      {gitSummary === null && resolution.status === "error" && (
        <Button variant="ghost" size="sm" onClick={onRefreshGit}>
          {intl.formatMessage({ id: "worktree.retry" })}
        </Button>
      )}
      {setError ? (
        <span role="alert" className="basis-full text-ui-sm text-destructive">
          {setError}{" "}
          <Button variant="ghost" size="sm" onClick={() => void sets.refresh()}>
            {intl.formatMessage({ id: "worktree.retry" })}
          </Button>
        </span>
      ) : executionSetId &&
        !sets.loading &&
        !sets.ready.some((snapshot) => snapshot.id === executionSetId) ? (
        <span role="alert" className="basis-full text-ui-sm text-warning">
          {intl.formatMessage({ id: "worktree.set.unavailable" })}
        </span>
      ) : null}
      {resolution.needsLocalEnvironment ? (
        <span role="status" className="basis-full text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.flex.environment.worksetChoice" })}{" "}
          <Button
            variant="outline"
            size="sm"
            onClick={() => choose(scope, { localEnvironmentForNewSet: true })}
          >
            {intl.formatMessage({ id: "worktree.flex.environment.useLocalOnce" })}
          </Button>
        </span>
      ) : resolution.status === "unavailable" && !executionSetId && !capabilityMessage ? (
        <span role="alert" className="basis-full text-ui-sm text-warning">
          {intl.formatMessage(
            { id: "worktree.priority.unavailable" },
            { label: intl.formatMessage({ id: `worktree.mode.${resolution.mode}` }) },
          )}
        </span>
      ) : null}
      {worktree && capabilityMessage ? (
        <span
          role="alert"
          title={capability.error ?? capability.capabilities?.reason ?? capabilityMessage}
          className={`min-w-0 max-w-64 truncate text-ui-sm ${capability.error ? "text-destructive" : "text-warning"}`}
        >
          {capabilityMessage}
          {capability.error && resolution.status === "error" ? (
            <Button variant="ghost" size="sm" onClick={capability.refresh}>
              {intl.formatMessage({ id: "worktree.retry" })}
            </Button>
          ) : null}
        </span>
      ) : null}
      {/* 设置按钮必须排在提示之后；复用已有绑定时不显示修改未来策略的入口。 */}
      {showMode && !selection?.existingBinding && !executionSetId && !checkingWorkset ? (
        <DraftExecutionSettingsPopover
          key={scope}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          showEnvironmentPolicy={worktree && !capability.collaboration}
        />
      ) : null}
      {modeError?.scope === scope ? (
        <span role="alert" className="basis-full break-words text-ui-sm text-destructive">
          {modeError.message}
        </span>
      ) : null}
    </div>
  );
}
