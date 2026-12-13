import { useRemoteProjectDevices } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useLayoutEffect, useRef, useState } from "react";
import { FolderPlus, Folders, GitBranch, LoaderCircle, Monitor } from "lucide-react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import {
  isSameLocalProjectPath,
  LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT,
  projectMemberIsInOrigin,
  projectMemberWorkspaceIdentity,
  type ProjectMember,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/shared/lib/utils.js";
import { ProjectSortableMember } from "./ProjectSortableMember.js";
import { useProjectEditorText } from "./projectEditorText.js";
import { ProjectFolderHint } from "./ProjectFolderHint.js";
import { useProjectWorksetTargets } from "@/features/worktree/hooks/useProjectWorktreeChoices.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { ProjectMemberWorktreePicker } from "./ProjectMemberWorktreePicker.js";

export function ProjectSourceFolders({
  members,
  primaryPath,
  primaryMemberId,
  identityAnchorPath,
  primaryLocked,
  disabled,
  checking,
  remote = false,
  ready = true,
  errors,
  dragging,
  addTestId,
  onAdd,
  onGitRepository,
  onExistingProject,
  onRemoteFolder,
  identityAnchorMemberId,
  onSetPrimary,
  onChange,
  onRemove,
  showMoveActions = false,
  onReorder,
  worktreeChoices,
}: {
  members: ProjectMember[];
  primaryPath?: string;
  primaryMemberId?: string;
  identityAnchorPath?: string;
  primaryLocked: boolean;
  disabled: boolean;
  checking: boolean;
  remote?: boolean;
  ready?: boolean;
  errors?: Record<string, string>;
  dragging?: boolean;
  canDrop?: boolean;
  addTestId?: string;
  onAdd(): void;
  onGitRepository?(): void;
  onExistingProject?(): void;
  onRemoteFolder?(): void;
  identityAnchorMemberId?: string;
  onSetPrimary?(id: string): void;
  onChange(member: ProjectMember): void;
  onRemove(id: string): void;
  showMoveActions?: boolean;
  onReorder?(activeId: string, overId: string): void;
  worktreeChoices?: {
    workspacePath: string;
    workspaceIdentity?: string;
    remoteSessionId?: string;
    projectId: string;
    executionSetId?: string;
  };
}) {
  const text = useProjectEditorText();
  const devices = useRemoteProjectDevices();
  const { locale } = useLCodeIntl();
  const targets = useProjectWorksetTargets(
    worktreeChoices?.workspacePath ?? "",
    worktreeChoices?.workspaceIdentity,
    worktreeChoices?.projectId ?? "",
    worktreeChoices?.remoteSessionId,
  );
  const [selectedSet, setSelectedSet] = useState(worktreeChoices?.executionSetId);
  const setId = targets.sets.some(({ id }) => id === selectedSet)
    ? selectedSet
    : !selectedSet && targets.sets.length === 1
      ? targets.sets[0]?.id
      : undefined;
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // 设为主要会把原行移到首位；提交后显式显示新首行，不能让滚动锚定把标记留在视口外。
    listRef.current?.scrollTo({ top: 0 });
  }, [primaryMemberId]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="grid shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 text-ui-sm sm:grid-cols-[auto_minmax(0,1fr)_auto]">
        <span className="shrink-0">
          {text("folders")} · {members.length}
        </span>
        <ProjectFolderHint />
        <div
          className={cn(
            "col-span-2 grid w-full gap-2 sm:col-span-1 sm:ml-auto sm:flex sm:w-auto sm:flex-wrap sm:justify-end",
            onExistingProject ? "grid-cols-4" : "grid-cols-3",
          )}
          data-testid="project-folder-actions"
        >
          {onExistingProject ? (
            <Button
              size="sm"
              variant="outline"
              className="min-w-0 max-sm:flex-col max-sm:gap-1 max-sm:py-2 max-sm:whitespace-normal max-sm:text-ui-sm"
              aria-haspopup="dialog"
              disabled={disabled || members.length >= LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT}
              onClick={onExistingProject}
            >
              <Folders className="size-4 text-foreground-subtle" />
              {text("existingProjectPicker")}
            </Button>
          ) : null}
          {onRemoteFolder ? (
            <Button
              size="sm"
              variant="outline"
              className="min-w-0 max-sm:flex-col max-sm:gap-1 max-sm:py-2 max-sm:whitespace-normal max-sm:text-ui-sm"
              data-testid="project-add-remote-folder"
              disabled={disabled || members.length >= LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT}
              onClick={onRemoteFolder}
            >
              <Monitor className="size-4 text-foreground-subtle" />
              {locale.startsWith("zh") ? "远程目录" : "Remote folder"}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            className="min-w-0 max-sm:flex-col max-sm:gap-1 max-sm:py-2 max-sm:whitespace-normal max-sm:text-ui-sm"
            data-testid={addTestId}
            disabled={disabled || !ready || members.length >= LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT}
            onClick={onAdd}
          >
            {checking ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <FolderPlus className="size-4" />
            )}
            {text("add")}
          </Button>
          {onGitRepository ? (
            <Button
              size="sm"
              variant="outline"
              className="min-w-0 max-sm:flex-col max-sm:gap-1 max-sm:py-2 max-sm:whitespace-normal max-sm:text-ui-sm"
              data-testid="project-git-repository"
              disabled={disabled || !ready}
              onClick={onGitRepository}
            >
              <GitBranch className="size-4" />
              {text("gitRepository")}
            </Button>
          ) : null}
        </div>
      </div>
      {targets.sets.length > 1 || (targets.sets.length > 0 && !setId) ? (
        <div className="flex justify-end">
          <Select value={setId ?? ""} onValueChange={setSelectedSet} disabled={disabled}>
            <SelectTrigger size="sm" className="max-w-full" aria-label={text("memberTreeWorkset")}>
              <SelectValue placeholder={text("memberTreeWorkset")} />
            </SelectTrigger>
            <SelectContent align="end">
              {targets.sets.map((set) => (
                <SelectItem key={set.id} value={set.id}>
                  {set.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {targets.error ? (
        <p role="alert" className="break-words text-ui-sm">
          {targets.error}
        </p>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={({ active, over }) => {
          if (!disabled && over && active.id !== over.id)
            onReorder?.(String(active.id), String(over.id));
        }}
      >
        <SortableContext
          items={members.map((member) => member.id)}
          strategy={verticalListSortingStrategy}
        >
          <div
            data-testid="project-folder-list"
            ref={listRef}
            aria-busy={checking}
            className={cn(
              "min-h-28 flex-1 divide-y divide-border overflow-y-auto overscroll-contain rounded-xl border border-border [overflow-anchor:none]",
              dragging ? "border-border-hover bg-surface-hover" : "bg-surface",
            )}
          >
            {members.length ? (
              members.map((member, index) => (
                <ProjectSortableMember
                  key={member.id}
                  sortable={Boolean(onReorder)}
                  primarySortable={showMoveActions}
                  member={member}
                  primary={
                    primaryMemberId
                      ? member.id === primaryMemberId
                      : Boolean(primaryPath && isSameLocalProjectPath(primaryPath, member.path))
                  }
                  identityAnchor={Boolean(
                    identityAnchorMemberId
                      ? member.id === identityAnchorMemberId
                      : identityAnchorPath &&
                          isSameLocalProjectPath(identityAnchorPath, member.path),
                  )}
                  primaryLocked={primaryLocked}
                  disabled={disabled}
                  deviceLabel={
                    member.source?.kind === "remote"
                      ? (devices?.model.devices.find(
                          (item) => item.key === (member.source as { deviceId: string }).deviceId,
                        )?.profile?.name ?? member.source.deviceId)
                      : undefined
                  }
                  remote={member.source ? member.source.kind === "remote" : remote}
                  ready={ready}
                  error={errors?.[member.id] ?? errors?.[member.path]}
                  onChange={onChange}
                  worktreeControl={
                    setId &&
                    worktreeChoices &&
                    projectMemberIsInOrigin(member, worktreeChoices.workspaceIdentity) ? (
                      <ServiceProvider services={targets.services}>
                        <ProjectMemberWorktreePicker
                          key={setId}
                          path={member.path}
                          identity={projectMemberWorkspaceIdentity(
                            member,
                            worktreeChoices.workspaceIdentity,
                          )}
                          value={member.worktreeChoices?.[setId]}
                          disabled={disabled}
                          onChange={(choice) => {
                            const choices = { ...member.worktreeChoices };
                            if (choice) choices[setId] = choice;
                            else delete choices[setId];
                            onChange({
                              ...member,
                              worktreeChoices: Object.keys(choices).length ? choices : undefined,
                            });
                          }}
                        />
                      </ServiceProvider>
                    ) : undefined
                  }
                  onRemove={() => onRemove(member.id)}
                  // 中文依据：编辑排序只改变显示顺序。箭头和拖拽共用成员 ID，避免从索引反推主要目录。
                  onMoveUp={
                    showMoveActions && onReorder && index > 0
                      ? () => onReorder(member.id, members[index - 1]!.id)
                      : undefined
                  }
                  onMoveDown={
                    showMoveActions && onReorder && index < members.length - 1
                      ? () => onReorder(member.id, members[index + 1]!.id)
                      : undefined
                  }
                  onSetPrimary={onSetPrimary ? () => onSetPrimary(member.id) : undefined}
                />
              ))
            ) : (
              <p className="flex h-full items-center justify-center px-3 text-ui-sm text-foreground-subtle">
                {text("addHint")}
              </p>
            )}
          </div>
        </SortableContext>
      </DndContext>
    </section>
  );
}
