import { useState } from "react";
import { Check, ChevronDown, GitBranch } from "lucide-react";
import {
  replaceRemoteWorkspaceIdentityPath,
  supportsLocalExecutionSet,
  worktreeBranchNameSchema,
  type ProjectMemberWorktreeChoice,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { TooltipButton } from "@/components/controls/TooltipButton.js";
import { Input } from "@/components/ui/input.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useProjectMemberGitSummary } from "@/features/worktree/hooks/useProjectWorktreeChoices.js";
import { useWorktreeBaseBranches } from "@/features/worktree/hooks/useWorktreeBaseBranches.js";
import { useProjectWorktrees } from "@/features/worktree/hooks/useProjectWorktrees.js";
import { useProjectEditorText } from "./projectEditorText.js";

export function ProjectMemberWorktreePicker({
  path,
  identity,
  value,
  disabled,
  onChange,
}: {
  path: string;
  identity?: string;
  value?: ProjectMemberWorktreeChoice;
  disabled: boolean;
  onChange(value: ProjectMemberWorktreeChoice | undefined): void;
}) {
  const text = useProjectEditorText();
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const summary = useProjectMemberGitSummary(path, identity);
  const git = Boolean(summary?.isRepository);
  const root = summary?.repoRoot || path;
  const rootIdentity = identity
    ? (replaceRemoteWorkspaceIdentityPath(identity, root) ?? undefined)
    : undefined;
  const loadWorktrees = git && (open || value?.kind === "reuse");
  const trees = useProjectWorktrees(root, rootIdentity, loadWorktrees);
  const memberTrees = useProjectWorktrees(path, identity, loadWorktrees && path !== root);
  const branches = useWorktreeBaseBranches(path, identity, git && open);
  if (!git) return null;
  const bindings = [
    ...new Map(
      [...trees.bindings, ...memberTrees.bindings].map((item) => [item.id, item]),
    ).values(),
  ];
  const selected =
    value?.kind === "reuse"
      ? bindings.find((binding) => binding.id === value.bindingId)
      : undefined;
  const eligible = bindings.filter(
    (binding) =>
      binding.status === "ready" &&
      binding.ownerRef?.kind === "worktree" &&
      supportsLocalExecutionSet(binding),
  );
  const name =
    value?.kind === "create"
      ? value.baseRef
      : selected?.displayName || selected?.branch || (value ? text("reuseMemberTree") : undefined);
  const label =
    value?.kind === "reuse"
      ? text("reuseMemberTree")
      : value
        ? text("memberTreeBase")
        : text("memberTreeChoose");
  const selectionLabel = name ? `${label} · ${name}` : label;
  const choose = (choice: ProjectMemberWorktreeChoice | undefined) => {
    onChange(choice);
    setOpen(false);
  };
  const branchName = newName.trim();
  const validName = !branchName || worktreeBranchNameSchema.safeParse(branchName).success;
  const selectBase = (baseRef: string) =>
    choose({ kind: "create", baseRef, ...(branchName ? { branchName } : {}) });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setNewName(value?.kind === "create" ? (value.branchName ?? "") : "");
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={name ? "sm" : "icon-sm"}
          disabled={disabled}
          data-testid="project-member-worktree"
          className="max-w-36 gap-1"
          title={
            value?.kind === "create" && value.branchName
              ? `${selectionLabel} → ${value.branchName}`
              : selectionLabel
          }
          aria-label={selectionLabel}
        >
          <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
          {name ? <span className="min-w-0 truncate">{name}</span> : null}
          {name ? <ChevronDown className="size-3 shrink-0" aria-hidden="true" /> : null}
        </Button>
      </PopoverTrigger>
      {open ? (
        <PopoverContent
          align="end"
          collisionPadding={10}
          className="max-h-[var(--radix-popover-content-available-height)] gap-2 overflow-y-auto p-2"
          data-testid="project-member-worktree-options"
        >
          {eligible.length ? (
            <>
              <p className="px-1 text-ui-sm font-medium">{text("reuseMemberTree")}</p>
              <p className="px-1 text-ui-xs text-foreground-subtle">{text("memberTreeShared")}</p>
              {eligible.map((binding) => (
                <TooltipButton
                  key={binding.id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto min-w-0 justify-between px-2 text-left"
                  aria-pressed={value?.kind === "reuse" && binding.id === value.bindingId}
                  hint={binding.checkoutPath}
                  onClick={() =>
                    choose({
                      kind: "reuse",
                      bindingId: binding.id,
                      sourcePath: binding.originalWorkspacePath,
                    })
                  }
                >
                  <span className="min-w-0">
                    <span className="block truncate">{binding.displayName || binding.branch}</span>
                    <span className="block truncate text-ui-xs text-foreground-subtle">
                      {binding.branch} · {binding.checkoutPath}
                    </span>
                  </span>
                  {selected?.id === binding.id ? (
                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : null}
                </TooltipButton>
              ))}
            </>
          ) : null}
          {trees.loading || memberTrees.loading ? (
            <p role="status" className="px-1 text-ui-sm">
              {text("checking")}
            </p>
          ) : null}
          {trees.error || memberTrees.error ? (
            <p role="alert" className="break-words px-1 text-ui-sm">
              {trees.error ?? memberTrees.error}
            </p>
          ) : null}
          <div className={eligible.length ? "space-y-1 border-t border-border pt-2" : "space-y-1"}>
            <p className="px-1 text-ui-sm font-medium">{text("memberTreeBase")}</p>
            <Input
              aria-label={text("memberTreeBranch")}
              placeholder={text("memberTreeBranch")}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              aria-invalid={!validName}
            />
            {!validName ? (
              <p className="px-1 text-ui-xs text-destructive">{text("memberTreeBranchInvalid")}</p>
            ) : null}
            {[
              { ref: "HEAD", label: text("memberTreeHead") },
              ...(branches.result?.branches ?? []).map(({ name }) => ({ ref: name, label: name })),
            ].map(({ ref, label }) => {
              const current = value?.kind === "create" && value.baseRef === ref;
              return (
                <Button
                  key={ref}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-between"
                  disabled={!validName}
                  aria-pressed={current}
                  onClick={() => selectBase(ref)}
                >
                  <span className="min-w-0 truncate">{label}</span>
                  {current ? <Check className="size-3.5 shrink-0" aria-hidden="true" /> : null}
                </Button>
              );
            })}
            {branches.error ? (
              <p role="alert" className="break-words px-1 text-ui-sm">
                {branches.error}
              </p>
            ) : null}
          </div>
          {value ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => choose(undefined)}>
              {text("memberTreeDefault")}
            </Button>
          ) : null}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
