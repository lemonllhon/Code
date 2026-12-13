import { useRemoteProjectDevices } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { RemoteProjectFolderPicker } from "@/features/sidebar/tree/RemoteProjectFolderPicker.js";
import { ExistingProjectFolderPicker } from "@/features/sidebar/tree/ExistingProjectFolderPicker.js";
import {
  projectMemberKey,
  projectMemberWorkspaceIdentity,
  projectOriginFolderPaths,
  findProjectDefinition,
} from "@lcode/shared";
import { useRef, useState } from "react";
import {
  LOCAL_PROJECT_NAME_MAX_LENGTH,
  LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT,
  createUuid,
  TID_CREATE_PROJECT_ADD_FOLDER,
  TID_CREATE_PROJECT_DIALOG,
  TID_CREATE_PROJECT_NAME,
  TID_CREATE_PROJECT_SUBMIT,
  reorderProjectMembers,
  type LocalProjectCreateRequest,
  type ProjectMember,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useProjectFolderDrop } from "@/features/sidebar/hooks/useProjectFolderDrop.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { mergeLocalProjectFolderPaths } from "@/features/sidebar/createProjectFolderDrop.js";
import { ProjectDialogContent } from "@/features/sidebar/tree/ProjectDialogContent.js";
import { ProjectSourceFolders } from "@/features/sidebar/tree/ProjectSourceFolders.js";
import { useProjectEditorText } from "@/features/sidebar/tree/projectEditorText.js";
import { GitRepositoryWizard } from "@/features/git/workspace/GitRepositoryWizard.js";

export function ChatEmptyCreateProjectDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (request: LocalProjectCreateRequest) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const text = useProjectEditorText();
  const platform = usePlatform();
  const services = useBaseWorkspaceServices();
  const { settings } = useSettings(services);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [members, setMembers] = useState<ProjectMember[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<"form" | "git" | "remote" | "existing-project">("form");
  const remoteDevices = useRemoteProjectDevices();
  const [projectId, setProjectId] = useState(createUuid);
  const generation = useRef(0);
  const requestWizardClose = useRef<(() => void) | null>(null);
  const sourceFolderPaths = members.map((member) => member.path);
  const projects = settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [];
  const primary = members[0];
  const baseProject = primary
    ? findProjectDefinition(projects, primary.path, projectMemberWorkspaceIdentity(primary))
    : undefined;
  const returnToForm = () => setPage("form");
  const reset = () => {
    generation.current++;
    setName("");
    setNameTouched(false);
    setMembers([]);
    setSubmitting(false);
    setSelecting(false);
    setError(null);
    returnToForm();
    setProjectId(createUuid());
  };
  const handleOpenChange = (nextOpen: boolean) => {
    if (submitting) return;
    // 中文依据：目录选择页与项目表单共用 Dialog，关闭子页时回到草稿再由用户决定是否放弃。
    if (!nextOpen && page === "existing-project") {
      returnToForm();
      return;
    }
    if (!nextOpen) reset();
    onOpenChange(nextOpen);
  };
  const addMembers = (added: ProjectMember[]) => {
    setMembers((current) => {
      const combined = [...current];
      for (const member of added) {
        if (combined.some((item) => projectMemberKey(item) === projectMemberKey(member))) continue;
        if (combined.length >= LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT) {
          setError(text("limit"));
          break;
        }
        combined.push(member);
      }
      return combined;
    });
    if (!nameTouched && !name.trim() && added.length) setName(getPathLeaf(added[0]!.path));
  };
  const mergeFolders = (paths: string[]) => {
    const merged = mergeLocalProjectFolderPaths([], paths);
    addMembers(
      merged.paths.map((path) => ({
        id: crypto.randomUUID(),
        path,
        source: { kind: "local" },
        role: "",
        label: "",
        description: "",
        enabled: true,
      })),
    );
    if (merged.discardedForLimitCount) setError(text("limit"));
    return (
      !merged.discardedForLimitCount &&
      members.length +
        merged.addedPaths.filter(
          (path) =>
            !members.some(
              (member) =>
                projectMemberKey(member) === projectMemberKey({ path, source: { kind: "local" } }),
            ),
        ).length <=
        LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT
    );
  };
  const drop = useProjectFolderDrop({
    enabled: open && page === "form",
    busy: submitting || selecting,
    services,
    onFolders: (paths) => {
      mergeFolders(paths);
    },
    onError: setError,
  });
  const busy = submitting || selecting || drop.checking;
  const handleAddFolders = async () => {
    const token = generation.current;
    setSelecting(true);
    setError(null);
    try {
      const paths = platform.selectDirectories
        ? await platform.selectDirectories()
        : [await platform.selectDirectory()].filter((path): path is string => Boolean(path));
      if (token === generation.current && paths.length) mergeFolders(paths);
    } catch (failure) {
      if (token === generation.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (token === generation.current) setSelecting(false);
    }
  };
  const canSubmit = Boolean(name.trim() && members.some((member) => member.enabled) && !busy);
  const handleSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const primary = members[0]!;
      const workspaceIdentity = projectMemberWorkspaceIdentity(primary);
      await onCreate({
        projectId,
        allowSharedPrimary: true,
        name,
        sourceFolderPaths: projectOriginFolderPaths(members, primary.path, workspaceIdentity),
        members,
        workspaceIdentity,
        primaryMemberId: primary.id,
      });
      reset();
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSubmitting(false);
    }
  };
  return (
    <Dialog open={open && !remoteDevices?.suspended} onOpenChange={handleOpenChange}>
      {/* 页面切换复用同一 Portal、遮罩与内容节点，避免开场动画随子页重播。 */}
      <ProjectDialogContent
        page={page}
        data-testid={TID_CREATE_PROJECT_DIALOG}
        onWizardEscape={() => requestWizardClose.current?.()}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
      >
        {page === "existing-project" ? (
          <ExistingProjectFolderPicker
            projects={projects}
            members={members}
            onCancel={returnToForm}
            onAdd={(member) => {
              addMembers([{ ...member, id: createUuid(), enabled: true }]);
              returnToForm();
            }}
          />
        ) : page === "remote" ? (
          <RemoteProjectFolderPicker
            onCancel={returnToForm}
            onAdd={(member) => {
              addMembers([member]);
              returnToForm();
            }}
          />
        ) : page === "git" ? (
          <GitRepositoryWizard
            requestCloseRef={requestWizardClose}
            useBaseHost
            initialDirectory={
              members.find((member) => !member.source || member.source.kind === "local")?.path
            }
            onClose={returnToForm}
            canAddPath={(path) =>
              sourceFolderPaths.length < LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT ||
              members.some(
                (member) =>
                  projectMemberKey(member) ===
                  projectMemberKey({ path, source: { kind: "local" } }),
              )
            }
            onImported={async (path) => mergeFolders([path])}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="pr-8 text-ui-lg font-semibold">
                {intl.formatMessage({ id: "chat.empty.createProject.title" })}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {intl.formatMessage({ id: "chat.empty.createProject.description" })}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="-mr-2 flex flex-col gap-3 pr-2">
              <label className="block shrink-0 space-y-1.5 text-ui-sm">
                <span>{text("name")}</span>
                <Input
                  autoFocus
                  size="lg"
                  value={name}
                  maxLength={LOCAL_PROJECT_NAME_MAX_LENGTH}
                  data-testid={TID_CREATE_PROJECT_NAME}
                  disabled={busy}
                  placeholder={text("name")}
                  onChange={(event) => {
                    setNameTouched(true);
                    setName(event.target.value);
                    setError(null);
                  }}
                />
              </label>
              {baseProject ? (
                <p role="status" className="break-words text-ui-sm text-muted-foreground">
                  {text("combinationWith")} <strong>{baseProject.name}</strong>
                </p>
              ) : null}
              <ProjectSourceFolders
                members={members}
                primaryPath={sourceFolderPaths[0]}
                primaryMemberId={members[0]?.id}
                primaryLocked={false}
                disabled={busy}
                checking={selecting || drop.checking}
                dragging={drop.dragging}
                canDrop={drop.canDrop}
                addTestId={TID_CREATE_PROJECT_ADD_FOLDER}
                onExistingProject={projects.length ? () => setPage("existing-project") : undefined}
                onRemoteFolder={() => setPage("remote")}
                onAdd={() => void handleAddFolders()}
                onGitRepository={() => setPage("git")}
                onSetPrimary={(id) =>
                  setMembers((current) => [
                    ...current.filter((member) => member.id === id),
                    ...current.filter((member) => member.id !== id),
                  ])
                }
                onReorder={(activeId, overId) =>
                  setMembers((current) =>
                    reorderProjectMembers(current, current[0]?.id, activeId, overId),
                  )
                }
                onChange={(next) =>
                  setMembers((current) =>
                    current.map((member) => (member.id === next.id ? next : member)),
                  )
                }
                onRemove={(id) => {
                  setMembers(members.filter((member) => member.id !== id));
                  setError(null);
                }}
              />
              {members.length > 0 && !members.some((member) => member.enabled) ? (
                <p role="alert" className="text-ui-sm text-destructive">
                  {text("noSelection")}
                </p>
              ) : null}
              {error ? (
                <p role="alert" className="text-ui-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={submitting}
                onClick={() => handleOpenChange(false)}
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                data-testid={TID_CREATE_PROJECT_SUBMIT}
                disabled={!canSubmit}
                onClick={() => void handleSubmit()}
              >
                {baseProject
                  ? text("createCombination")
                  : intl.formatMessage({ id: "chat.empty.createProject.submit" })}
              </Button>
            </DialogFooter>
          </>
        )}
      </ProjectDialogContent>
    </Dialog>
  );
}
