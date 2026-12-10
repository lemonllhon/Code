import { useEffect, useId, useRef, useState } from "react";
import { worktreeBranchNameSchema, type GitLocalBranch } from "@lcode/shared";
import { ChevronDownIcon, GitBranchIcon, LoaderIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { Switch } from "@/components/ui/switch.js";
import {
  GitBranchPickerContent,
  focusBranchPickerSearch,
} from "@/features/git/branch-switcher/GitBranchPickerContent.js";
import { GitBranchDeletionDialog } from "@/features/git/branch-switcher/GitBranchDeletionDialog.js";
import { useWorktreeBaseBranches } from "@/features/worktree/hooks/useWorktreeBaseBranches.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { Label } from "@/components/ui/label.js";

export function WorktreeBaseBranchPicker({
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  baseRef,
  branchName,
  currentBranchName,
  frozen,
  supported,
  onChoose,
  onChooseBranchName,
  onReuse,
  reuseSelected = false,
  reuseLabelId = "worktree.flex.reuseCheckout",
  onStopReuse,
  onRefreshGit,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  baseRef?: string;
  branchName?: string;
  currentBranchName: string | null;
  frozen: boolean;
  supported: boolean;
  onChoose: (baseRef: string | undefined) => void;
  onChooseBranchName: (branchName: string | undefined) => void;
  onReuse?: (branch: GitLocalBranch, signal: AbortSignal) => Promise<boolean>;
  reuseSelected?: boolean;
  reuseLabelId?: string;
  onStopReuse?: () => void;
  onRefreshGit: () => void;
}) {
  const { intl } = useLCodeIntl();
  const branchInputId = useId();
  const scope = workspaceIdentity?.trim() || workspacePath;
  const [open, setOpen] = useState(false);
  const [customRef, setCustomRef] = useState("");
  const [customBranch, setCustomBranch] = useState("");
  const [reusing, setReusing] = useState(false);
  const [reuseError, setReuseError] = useState<string>();
  const reuseRequest = useRef<AbortController>(null);
  const [deleting, setDeleting] = useState<{ scope: string; branch: GitLocalBranch } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const branches = useWorktreeBaseBranches(
    workspacePath,
    workspaceIdentity,
    !frozen && (open || Boolean(onReuse && baseRef)),
  );
  const existingBranch = onReuse
    ? branches.result?.branches.find(
        (branch) => branch.name === baseRef && !branch.isCurrent && branch.checkedOutPath,
      )
    : undefined;
  useEffect(() => () => reuseRequest.current?.abort(), [scope, frozen, baseRef]);
  const reuseBranch = async () => {
    if (!onReuse || !existingBranch || frozen || reuseRequest.current) return;
    const request = new AbortController();
    reuseRequest.current = request;
    setReusing(true);
    setReuseError(undefined);
    try {
      if (!(await onReuse(existingBranch, request.signal)) && !request.signal.aborted) {
        setReuseError(intl.formatMessage({ id: "worktree.flex.reuseUnavailable" }));
      }
    } catch (error) {
      if (!request.signal.aborted) setReuseError(getErrorMessage(error));
    } finally {
      if (reuseRequest.current === request) {
        reuseRequest.current = null;
        setReusing(false);
      }
    }
  };
  const name = customBranch.trim();
  const branchError = name
    ? !worktreeBranchNameSchema.safeParse(name).success
      ? "worktree.flex.branchInvalid"
      : branches.result?.branches.some((branch) => branch.name === name)
        ? "worktree.flex.branchExists"
        : undefined
    : undefined;
  const chooseBranch = () => {
    if (branchError || frozen) return;
    // 原底部输入将新分支名误写入 baseRef，直到创建才报 revision 错；现在独立保存创建意图。
    onChooseBranchName(name || undefined);
    setOpen(false);
  };
  const refresh = () => {
    void branches.refresh();
    onRefreshGit();
  };
  const reuseControl =
    existingBranch || reuseSelected ? (
      <label
        className="inline-flex min-h-7 min-w-0 items-center gap-2 text-ui-sm"
        onClick={(event) => event.stopPropagation()}
      >
        <Switch
          size="sm"
          checked={reuseSelected}
          disabled={frozen || reusing}
          aria-busy={reusing}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          onCheckedChange={(checked) => {
            if (checked) void reuseBranch();
            else {
              setReuseError(undefined);
              onStopReuse?.();
            }
          }}
        />
        <span className="min-w-0">{intl.formatMessage({ id: reuseLabelId })}</span>
      </label>
    ) : null;
  return (
    <>
      <Popover
        open={open && !frozen}
        onOpenChange={(value) => {
          if (!value) reuseRequest.current?.abort();
          setReuseError(undefined);
          setCustomRef(baseRef ?? "");
          setCustomBranch(branchName ?? "");
          setOpen(value);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            data-testid="worktree-base-trigger"
            variant="ghost"
            className="h-7 min-w-0 max-w-full shrink gap-1 rounded-md px-1 text-ui-sm"
            disabled={frozen || !supported}
            title={`${baseRef ?? currentBranchName ?? "HEAD"}${branchName ? ` → ${branchName}` : ""}`}
          >
            <GitBranchIcon className="size-4 shrink-0 text-foreground-subtle" />
            <span className="min-w-0 truncate">
              {reuseSelected ? null : <>{intl.formatMessage({ id: "worktree.base" })}: </>}
              {baseRef ?? currentBranchName ?? "HEAD"}
              {branchName ? ` → ${branchName}` : ""}
            </span>
            {branches.loading ? (
              <LoaderIcon className="size-3.5 animate-spin text-foreground-subtle" />
            ) : (
              <ChevronDownIcon className="size-3.5 text-foreground-subtle" />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          data-testid="worktree-base-picker"
          side="top"
          align="start"
          className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-2rem)] gap-0 rounded-lg bg-menu p-0"
          onOpenAutoFocus={focusBranchPickerSearch}
        >
          {/* 基线复用本地分支列表的展示与键盘操作，仅保留只写草稿的选择命令。 */}
          <GitBranchPickerContent
            listRef={listRef}
            testId="worktree-base-list"
            className="max-h-64"
            branches={branches.result?.branches ?? []}
            currentBranchName={branches.result?.currentBranchName ?? currentBranchName}
            selectedBranchName={baseRef ?? "HEAD"}
            selectedBranchControl={reuseControl}
            currentBranchDirtyLabel={null}
            headOption
            loading={branches.loading}
            error={branches.error}
            onRetry={() => void branches.refresh()}
            disabled={frozen}
            description={
              onReuse ? undefined : intl.formatMessage({ id: "worktree.baseDescription" })
            }
            onSelect={(name) => {
              setReuseError(undefined);
              if (name === baseRef && reuseControl) return;
              onChoose(name === "HEAD" ? undefined : name);
              if (
                !onReuse ||
                !branches.result?.branches.some(
                  (branch) => branch.name === name && !branch.isCurrent && branch.checkedOutPath,
                )
              )
                setOpen(false);
            }}
            onDelete={(branch) => {
              setDeleting({ scope, branch });
              setOpen(false);
            }}
          />
          {reuseError ? (
            <p role="alert" className="break-words px-2 py-1 text-ui-sm text-destructive">
              {reuseError}
            </p>
          ) : null}
          {!reuseSelected && (
            <div className="min-w-0 space-y-2 border-t border-border p-2">
              <p className="break-words text-ui-sm text-foreground-subtle">
                {intl.formatMessage(
                  { id: "worktree.flex.branchFrom" },
                  { base: baseRef ?? "HEAD" },
                )}
              </p>
              <div className="space-y-1 text-ui-sm">
                <Label htmlFor={branchInputId}>
                  {intl.formatMessage({ id: "worktree.flex.branch" })}
                </Label>
                <div className="flex min-w-0 items-center gap-2">
                  <Input
                    data-testid="worktree-new-branch"
                    id={branchInputId}
                    aria-describedby={branchError ? `${branchInputId}-error` : undefined}
                    aria-label={intl.formatMessage({ id: "worktree.flex.branch" })}
                    placeholder={intl.formatMessage({ id: "worktree.flex.branchAuto" })}
                    value={customBranch}
                    aria-invalid={Boolean(branchError)}
                    onChange={(event) => setCustomBranch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.stopPropagation();
                        chooseBranch();
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    type="button"
                    disabled={Boolean(branchError) || (!name && !branchName)}
                    onClick={chooseBranch}
                  >
                    {intl.formatMessage({ id: "common.confirm" })}
                  </Button>
                </div>
              </div>
              {branchError ? (
                <p
                  id={`${branchInputId}-error`}
                  role="alert"
                  data-testid="worktree-new-branch-error"
                  className="text-ui-sm text-destructive"
                >
                  {intl.formatMessage({ id: branchError })}
                </p>
              ) : null}
              <Disclosure
                label={intl.formatMessage({ id: "worktree.flex.otherBase" })}
                triggerProps={{ "data-testid": "worktree-custom-base" }}
                keepMounted
              >
                <div className="mt-2 flex min-w-0 items-center gap-2">
                  <Input
                    data-testid="worktree-base-ref"
                    aria-label={intl.formatMessage({ id: "worktree.flex.base" })}
                    placeholder={intl.formatMessage({ id: "worktree.flex.base" })}
                    value={customRef}
                    onChange={(event) => setCustomRef(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.stopPropagation();
                        if (customRef.trim()) {
                          onChoose(customRef.trim());
                          setOpen(false);
                        }
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    type="button"
                    disabled={!customRef.trim()}
                    onClick={() => {
                      onChoose(customRef.trim());
                      setOpen(false);
                    }}
                  >
                    {intl.formatMessage({ id: "common.confirm" })}
                  </Button>
                </div>
              </Disclosure>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <GitBranchDeletionDialog
        key={scope}
        workspacePath={workspacePath}
        workspaceIdentity={workspaceIdentity}
        workspaceRemoteSessionId={workspaceRemoteSessionId}
        branch={deleting?.scope === scope ? deleting.branch : null}
        onClose={() => setDeleting(null)}
        onRefresh={refresh}
        onDeleted={(name) => {
          setDeleting(null);
          if (baseRef === name) onChoose(undefined);
          refresh();
        }}
      />
    </>
  );
}
