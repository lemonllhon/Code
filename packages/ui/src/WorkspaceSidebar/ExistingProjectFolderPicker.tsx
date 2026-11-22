import { useState } from "react";
import { Check } from "lucide-react";
import { projectMemberKey, type ProjectDefinition, type ProjectMember } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useRemoteProjectDevices } from "@/hooks/useRemoteProjectDevices.js";
import { getPathLeaf } from "@/lib/path.js";
import { ProjectSourceIcon } from "@/ProjectSourceIcon.js";
import { ProjectDialogContent } from "./ProjectDialogContent.js";
import { useProjectEditorText } from "./projectEditorText.js";
import { projectImportCandidates } from "./projectImportCandidates.js";

export function ExistingProjectFolderPicker({
  projects,
  members,
  onAdd,
  onCancel,
}: {
  projects: ProjectDefinition[];
  members: ProjectMember[];
  onAdd(member: ProjectMember): void;
  onCancel(): void;
}) {
  const text = useProjectEditorText();
  const devices = useRemoteProjectDevices()?.model.devices;
  const [selectedId, setSelectedId] = useState<string>();
  const addedKeys = new Set(members.map((member) => projectMemberKey(member)));
  const choices = projectImportCandidates(projects, undefined, devices).map((choice) => {
    const key = projectMemberKey(choice.member);
    return { ...choice, id: JSON.stringify([choice.projectId, key]), added: addedKeys.has(key) };
  });
  const selected = choices.find((choice) => choice.id === selectedId && !choice.added);

  return (
    <ProjectDialogContent
      data-testid="existing-project-folder-picker"
      className="h-[min(38rem,calc(100dvh-2rem))] max-w-3xl"
    >
      <DialogHeader>
        <DialogTitle>{text("existingProjectPicker")}</DialogTitle>
        <DialogDescription className="sr-only">
          {text("existingProjectPickerHint")}
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="min-h-0 space-y-0.5">
        {choices.length ? (
          choices.map(({ id, name, member, added }) => (
            <Button
              key={id}
              variant="ghost"
              className="flex h-auto w-full min-w-0 justify-start gap-2 px-2 py-2 text-left"
              disabled={added}
              aria-pressed={selected?.id === id}
              title={member.path}
              onClick={() => setSelectedId(id)}
            >
              <ProjectSourceIcon kind={member.source?.kind === "remote" ? "remote" : "local"} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {name} · {getPathLeaf(member.path) || member.path}
                </span>
                <span className="block truncate text-ui-sm text-foreground-subtle">
                  {member.path}
                </span>
              </span>
              {selected?.id === id ? <Check className="size-4 shrink-0" /> : null}
            </Button>
          ))
        ) : (
          <p className="px-2 py-3 text-ui-sm text-foreground-subtle">
            {text("noAvailableFolders")}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>
          {text("back")}
        </Button>
        <Button disabled={!selected} onClick={() => selected && onAdd(selected.member)}>
          {text("add")}
        </Button>
      </DialogFooter>
    </ProjectDialogContent>
  );
}
