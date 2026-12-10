import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import { projectMemberKey } from "@lcode/shared";
import { projectImportCandidates } from "./projectImportCandidates.js";
import { useRemoteProjectDevices } from "@/features/remote-connection/hooks/useRemoteProjectDevices.js";
import { RemoteProjectFolderPicker } from "./RemoteProjectFolderPicker.js";
import { projectMemberIsInOrigin } from "@lcode/shared";
import { useRef, useState } from "react";
import { Folder, LoaderCircle } from "lucide-react";
import { isSameLocalProjectPath, LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT } from "@lcode/shared";
import type { SidebarProjectEditorTarget as ProjectTarget } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import { useProjectEditor } from "@/features/sidebar/hooks/useProjectEditor.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { DirectoryBrowser } from "@/shared/components/directory-browser/DirectoryBrowser.js";
import { ProjectSourceFolders } from "./ProjectSourceFolders.js";
import { useProjectFolderDrop } from "@/features/sidebar/hooks/useProjectFolderDrop.js";
import { ProjectDialogContent } from "./ProjectDialogContent.js";
import { ProjectEditorFooter } from "./ProjectEditorFooter.js";
import {
  formatProjectMemberPurpose,
  useProjectEditorText,
  useProjectRoleText,
} from "./projectEditorText.js";
import { useSidebarText } from "./sidebarText.js";
import { GitRepositoryWizard } from "@/features/git/workspace/GitRepositoryWizard.js";

export function SidebarProjectEditor({
  target,
  onEditProject,
}: {
  target: ProjectTarget;
  onEditProject: (next: ProjectTarget | null, expected?: ProjectTarget) => void;
}) {
  const platform = usePlatform();
  const text = useProjectEditorText();
  const roleText = useProjectRoleText();
  const sidebar = useSidebarText();
  const close = () => onEditProject(null, target);
  const editor = useProjectEditor(target, close);
  const { draft, setDraft } = editor;
  const [browsing, setBrowsing] = useState(false);
  const [browserPath, setBrowserPath] = useState("");
  const [folderTab, setFolderTab] = useState("folders");
  const [selecting, setSelecting] = useState(false);
  const [subpage, setSubpage] = useState<"form" | "git" | "remote">("form");
  const requestWizardClose = useRef<(() => void) | null>(null);
  const page = subpage === "git" && !draft ? "form" : subpage;
  const returnToForm = () => setSubpage("form");
  const remoteDevices = useRemoteProjectDevices();
  // 中文依据：旧远端项目可能只有 attachment/target；不能因缺少 identity 就把仓库向导发到 Base Host。
  const remote = Boolean(
    target.workspaceIdentity?.trim() || target.remoteSessionId?.trim() || target.remoteTarget,
  );
  const drop = useProjectFolderDrop({
    enabled: page === "form" && !remote && folderTab === "folders" && editor.ready,
    busy: editor.checking || editor.saving || selecting,
    services: editor.baseServices,
    onFolders: async (paths) => {
      await editor.addFolders(paths);
    },
    onError: editor.reportFolderError,
  });
  const busy = editor.saving || editor.checking || selecting || drop.checking;
  const setMembers = editor.setMembers;
  const members = editor.orderedMembers;
  const availableFolders = projectImportCandidates(
    editor.projects,
    draft?.id,
    remoteDevices?.model.devices,
  );
  const add = async () => {
    if (!platform.canSelectFilePath) {
      setBrowserPath("");
      setBrowsing(true);
    } else {
      setSelecting(true);
      try {
        const paths = platform.selectDirectories
          ? await platform.selectDirectories()
          : [await platform.selectDirectory()].filter((path): path is string => Boolean(path));
        if (paths.length) await editor.addFolders(paths);
      } catch (failure) {
        editor.reportFolderError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        setSelecting(false);
      }
    }
  };
  return (
    <Dialog open={!remoteDevices?.suspended} onOpenChange={(open) => !open && close()}>
      <ProjectDialogContent
        page={page}
        data-testid="sidebar-project-editor"
        onWizardEscape={() => requestWizardClose.current?.()}
        onDragOver={drop.onDragOver}
        onDragLeave={drop.onDragLeave}
        onDrop={drop.onDrop}
      >
        {page === "remote" ? (
          <RemoteProjectFolderPicker
            onCancel={returnToForm}
            onAdd={(member) => {
              if (editor.addMember(member)) returnToForm();
            }}
          />
        ) : page === "git" && draft ? (
          <GitRepositoryWizard
            requestCloseRef={requestWizardClose}
            useBaseHost={!remote}
            workspaceIdentity={target.workspaceIdentity}
            workspaceRemoteSessionId={target.remoteSessionId}
            initialDirectory={draft.primaryFolderPath}
            onClose={returnToForm}
            canAddPath={(path) =>
              members.length < LOCAL_PROJECT_SOURCE_FOLDER_MAX_COUNT ||
              draft.sourceFolderPaths.some((existing) => isSameLocalProjectPath(existing, path))
            }
            onImported={async (path) => {
              // 中文依据：初始化已关联源目录只复用原成员，不能覆盖用途、参与状态或主目录身份。
              if (
                draft.sourceFolderPaths.some((existing) => isSameLocalProjectPath(existing, path))
              )
                return true;
              if (!remote) return editor.addFolder(path);
              const device = remoteDevices?.model.devices.find(
                (item) =>
                  item.profile &&
                  item.target &&
                  buildRemoteWorkspaceIdentity(draft.primaryFolderPath, item.target) ===
                    draft.workspaceIdentity,
              );
              if (!device?.profile) {
                editor.reportFolderError("Remote device configuration is missing");
                return false;
              }
              return editor.importMember({
                id: crypto.randomUUID(),
                path,
                role: "",
                label: "",
                description: "",
                enabled: true,
                source: {
                  kind: "remote",
                  deviceId: device.profile.id,
                  workspaceIdentity: buildRemoteWorkspaceIdentity(path, device.target),
                },
              });
            }}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="pr-8 text-ui-lg font-semibold">{text("title")}</DialogTitle>
              <DialogDescription className="sr-only">
                {target.label} · {target.workspacePath}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-4">
              {editor.loading ? (
                <div className="flex items-center gap-2 py-8 text-ui-sm text-foreground-subtle">
                  <LoaderCircle className="size-4 animate-spin" />
                  {text("checking")}
                </div>
              ) : null}
              {draft ? (
                <>
                  <label className="block space-y-2 text-ui-sm">
                    <span>{text("name")}</span>
                    <div className="relative">
                      <Folder className="absolute left-3 top-3 size-4 text-foreground-subtle" />
                      <Input
                        autoFocus
                        className="pl-10"
                        size="lg"
                        value={draft.name}
                        maxLength={100}
                        disabled={editor.saving}
                        onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                      />
                    </div>
                  </label>
                  <Tabs value={folderTab} onValueChange={setFolderTab} className="min-w-0 gap-3">
                    <TabsList className="w-full" aria-label={text("folders")}>
                      <TabsTrigger value="folders" disabled={busy}>
                        {text("folders")}
                      </TabsTrigger>
                      <TabsTrigger value="projects" disabled={busy || !editor.ready}>
                        {text("fromProject")}
                      </TabsTrigger>
                    </TabsList>
                    <TabsContent value="folders" className="min-w-0 space-y-3">
                      <ProjectSourceFolders
                        members={members}
                        primaryPath={draft.primaryFolderPath}
                        primaryMemberId={draft.primaryMemberId}
                        identityAnchorMemberId={
                          members.find(
                            (member) =>
                              projectMemberIsInOrigin(member, draft.workspaceIdentity) &&
                              isSameLocalProjectPath(member.path, draft.primaryFolderPath),
                          )?.id
                        }
                        primaryLocked={false}
                        disabled={busy}
                        checking={busy && !editor.saving}
                        remote={remote}
                        ready={editor.ready}
                        errors={editor.folderErrors}
                        dragging={drop.dragging}
                        canDrop={drop.canDrop}
                        onRemoteFolder={() => setSubpage("remote")}
                        onAdd={() => void add()}
                        onGitRepository={() => setSubpage("git")}
                        onSetPrimary={editor.setPrimaryMember}
                        onReorder={editor.reorderMembers}
                        showMoveActions
                        worktreeChoices={{ ...target, projectId: draft.id }}
                        onChange={(next) =>
                          setMembers(
                            (draft.members ?? []).map((member) =>
                              member.id === next.id ? next : member,
                            ),
                          )
                        }
                        onRemove={(id) =>
                          setMembers((draft.members ?? []).filter((member) => member.id !== id))
                        }
                      />
                      {browsing ? (
                        <div className="max-h-80 space-y-3 overflow-y-auto rounded-xl border border-border p-3">
                          {/* 中文依据：嵌入式浏览器只报告成功浏览的路径，由本编辑器显式确认，不能把未读取的输入路径当成已选择目录。 */}
                          <DirectoryBrowser
                            services={editor.baseServices}
                            embedded
                            onPathChange={setBrowserPath}
                            onCancel={() => setBrowsing(false)}
                            onSelect={() => {}}
                          />
                          <div className="flex justify-end gap-2">
                            <Button variant="ghost" onClick={() => setBrowsing(false)}>
                              {sidebar("cancel")}
                            </Button>
                            <Button
                              disabled={!browserPath || editor.checking}
                              onClick={() => {
                                setBrowsing(false);
                                void editor.addFolder(browserPath);
                              }}
                            >
                              {text("chooseFolder")}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </TabsContent>
                    <TabsContent value="projects" className="min-w-0">
                      <div className="h-48 space-y-1 overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-2">
                        {availableFolders.length ? (
                          availableFolders.map(({ projectId, name, path, member }) => (
                            <Button
                              key={`${projectId}:${projectMemberKey(member)}`}
                              variant="ghost"
                              className="h-auto w-full justify-start py-2 text-left"
                              disabled={
                                busy ||
                                !editor.ready ||
                                draft.members?.some(
                                  (existing) =>
                                    projectMemberKey(existing, draft.workspaceIdentity) ===
                                    projectMemberKey(member),
                                )
                              }
                              onClick={async () => {
                                // 中文依据：目录校验由同一草稿 owner 完成，成功后才切回设置页；失败不隐藏错误或丢失已有草稿。
                                if (await editor.importMember(member)) setFolderTab("folders");
                              }}
                            >
                              <span className="min-w-0">
                                <span className="block truncate">{name}</span>
                                <span className="block truncate text-ui-sm text-foreground-subtle">
                                  {path}
                                </span>
                              </span>
                            </Button>
                          ))
                        ) : (
                          <p className="flex h-full items-center justify-center text-ui-sm text-foreground-subtle">
                            {text("noAvailableFolders")}
                          </p>
                        )}
                      </div>
                    </TabsContent>
                  </Tabs>
                </>
              ) : null}
              {editor.error ? (
                <div
                  className="space-y-2 rounded-lg border border-border bg-surface p-3 text-ui-sm"
                  role="alert"
                >
                  <p className="whitespace-pre-wrap break-words">{editor.error}</p>
                  {editor.latest ? (
                    <div className="space-y-2" data-testid="project-conflict-latest">
                      <p>
                        {text("latest")}: {editor.latest.name} ·{" "}
                        {editor.latest.sourceFolderPaths.length} {text("affected")}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{editor.latest.description}</p>
                      <ul className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-border p-2">
                        {[
                          ...(editor.latest.members ??
                            editor.latest.sourceFolderPaths.map((path) => ({
                              id: path,
                              path,
                              label: "",
                              role: "",
                              description: "",
                              enabled: true,
                            }))),
                        ]
                          .sort(
                            (a, b) =>
                              (editor.latest!.memberOrder?.indexOf(a.id) ?? 0) -
                              (editor.latest!.memberOrder?.indexOf(b.id) ?? 0),
                          )
                          .map((member) => (
                            <li key={member.id} className="space-y-1 break-words">
                              <p className="font-medium">
                                {member.path.split(/[\\/]/).filter(Boolean).at(-1)}
                              </p>
                              <p className="break-all text-foreground-subtle">{member.path}</p>
                              {member.description || member.role ? (
                                <p className="whitespace-pre-wrap">
                                  {formatProjectMemberPurpose(member, roleText)}
                                </p>
                              ) : null}
                              <p className="text-foreground-subtle">
                                {text("defaultMember")} ·{" "}
                                {text(member.enabled ? "included" : "excluded")}
                              </p>
                            </li>
                          ))}
                      </ul>
                      {editor.latest.id === draft?.id ? (
                        <Button variant="outline" size="sm" onClick={editor.reviewLatest}>
                          {sidebar("reviewLatest")}
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            onEditProject({
                              ...target,
                              localProjectId: editor.latest!.id,
                              label: editor.latest!.name,
                            })
                          }
                        >
                          {text("editExisting")}
                        </Button>
                      )}
                    </div>
                  ) : editor.latest === null ? (
                    <p>{text("missing")}</p>
                  ) : !draft ? (
                    <Button variant="outline" onClick={() => void editor.load()}>
                      {text("reload")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </DialogBody>
            <ProjectEditorFooter
              saving={editor.saving}
              canSave={Boolean(
                draft?.name.trim() &&
                draft.members?.some((member) => member.enabled) &&
                editor.changed &&
                !busy &&
                editor.latest === undefined,
              )}
              onCancel={close}
              onSave={() => void editor.save()}
            />
          </>
        )}
      </ProjectDialogContent>
    </Dialog>
  );
}
