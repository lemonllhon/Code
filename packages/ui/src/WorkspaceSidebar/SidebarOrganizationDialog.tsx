import { useState } from "react";
import { Check, Hash, Plus, Search } from "lucide-react";
import {
  SIDEBAR_SECTION_LIMIT,
  sidebarEntryKey,
  type SidebarEntryRef,
  type SidebarMutation,
} from "@lcode/shared";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useSidebarOrganization } from "@/hooks/useSidebarOrganization.js";
import { normalizeSidebarMoveSelection } from "@/lib/sidebarOrganization.js";
import { useSidebarText } from "./sidebarText.js";
import {
  SidebarOrganizationMemberOptions,
  SidebarOrganizationMemberPreview,
} from "./SidebarOrganizationMembers.js";
import { SidebarSectionEditor } from "./SidebarSectionEditor.js";
import { SidebarSubmissionConfirmation } from "./SidebarSubmissionConfirmation.js";

interface OrganizationDialogProps {
  onTarget(entry: SidebarEntryRef): void;
  onSectionCreated(id: string): void;
}

export function SidebarOrganizationDialog(props: OrganizationDialogProps) {
  const dialog = useSidebarOrganization()?.dialog;
  if (!dialog) return null;
  if (dialog.type === "edit") return <SidebarSectionEditor key={dialog.sectionId} />;
  if (dialog.type === "undo" || dialog.type === "confirmPreviousSubmission")
    return <SidebarSubmissionConfirmation />;
  return <OrganizationDialogContent key={`${dialog.type}:${dialog.sectionId ?? ""}`} {...props} />;
}
function OrganizationDialogContent({ onTarget, onSectionCreated }: OrganizationDialogProps) {
  const organization = useSidebarOrganization()!;
  const dialog = organization.dialog!;
  const text = useSidebarText();
  const recovery = organization.unconfirmed?.dialog === dialog ? organization.unconfirmed : null;
  const viewSnapshot = recovery?.base ?? organization.snapshot;
  const { sections } = viewSnapshot;
  const section = sections.find((item) => item.id === dialog.sectionId);
  const savedCreation = recovery?.request.mutations.find((mutation) => mutation.type === "create");
  const savedRename = recovery?.request.mutations.find((mutation) => mutation.type === "rename");
  const savedMove = recovery?.request.mutations.find((mutation) => mutation.type === "move");
  const [title, setTitle] = useState(
    savedCreation?.section.title ??
      savedRename?.title ??
      (dialog.type === "rename" ? (section?.title ?? "") : ""),
  );
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState(savedMove ? (savedMove.sectionId ?? "natural") : "");
  const [entries, setEntries] = useState<SidebarEntryRef[]>(
    savedMove?.entries ?? dialog.entries ?? [],
  );
  const creating = dialog.type === "create" || dialog.type === "split";
  const editingTitle = dialog.type === "rename";
  const needsTitle = creating || editingTitle;
  const trimmedTitle = title.trim();
  const freezeDraft = dialog.type !== "target" && (organization.pending || Boolean(recovery));
  const atCapacity = creating && !recovery && sections.length >= SIDEBAR_SECTION_LIMIT;
  const chooseEntries = ["create", "add", "split", "target"].includes(dialog.type);
  const moving = dialog.type === "move";
  const assigningSection = moving || dialog.type === "add";
  const chooseSection = moving || (dialog.type === "add" && !dialog.sectionId);
  const needsEntries = moving || (chooseEntries && dialog.type !== "create");
  const [baseRevision, setBaseRevision] = useState(
    recovery?.request.expectedRevision ?? organization.snapshot.revision,
  );
  const choosingTarget = dialog.type === "target";
  const managingTarget = choosingTarget && dialog.purpose === "manage";
  const conflict = !choosingTarget && !recovery && baseRevision !== organization.snapshot.revision;
  const toNaturalPlacement = moving && target === "natural";
  const destination = toNaturalPlacement
    ? undefined
    : (section ?? sections.find((item) => item.id === target));
  const allowed = new Set((assigningSection ? destination : section)?.entries.map(sidebarEntryKey));
  const placement = new Map(
    sections.flatMap((group) =>
      group.entries.map((entry) => [sidebarEntryKey(entry), group] as const),
    ),
  );
  // 必须先从完整选择归并父子，再按目标过滤；否则已在目标的父容器会先被滤掉，导致自然会话被拆出。
  const moveEntries =
    assigningSection || creating
      ? normalizeSidebarMoveSelection(entries, viewSnapshot, organization.catalog)
      : entries;
  const moveOrigins = new Set(
    moving ? moveEntries.map((entry) => placement.get(sidebarEntryKey(entry))?.id) : [],
  );
  const canReturnToNatural = Array.from(moveOrigins).some((id) => id !== undefined);
  // 添加与移动只追加目标尚未包含的条目；返回自然位置只移除显式放置。
  const pendingEntries = recovery
    ? (savedMove?.entries ?? [])
    : assigningSection
      ? moveEntries.filter((entry) => {
          const key = sidebarEntryKey(entry);
          return toNaturalPlacement ? placement.has(key) : !allowed.has(key);
        })
      : moveEntries;
  const selected = new Set(entries.map(sidebarEntryKey));
  const options = organization.catalog.filter((item) => {
    const key = sidebarEntryKey(item.ref);
    const inSection = allowed.has(key);
    // 已在目标的选中父项仍需可取消，否则隐藏后它会继续吸收可见的子会话。
    if (dialog.type === "add" && inSection && !selected.has(key)) return false;
    if ((dialog.type === "split" || (choosingTarget && dialog.sectionId)) && !inSection)
      return false;
    return (
      !choosingTarget ||
      (item.ref.kind !== "task" && (!managingTarget || item.ref.kind !== "executionSet"))
    );
  });
  const catalog = options.filter((item) =>
    `${item.label} ${item.detail}`.toLowerCase().includes(query.toLowerCase()),
  );
  const targetOptions = choosingTarget
    ? new Set(
        options
          .filter((item) => managingTarget || item.available === true)
          .map((item) => sidebarEntryKey(item.ref)),
      )
    : new Set<string>();
  const splitChanged =
    dialog.type === "split" && entries.some((entry) => !allowed.has(sidebarEntryKey(entry)));
  // 候选列表可能包含禁用条目，也可能被搜索裁剪。无可用目标必须依据完整的可用集合。
  const noSectionTargets = choosingTarget && Boolean(dialog.sectionId) && !targetOptions.size;
  const invalidTarget =
    choosingTarget && entries.some((entry) => !targetOptions.has(sidebarEntryKey(entry)));
  const toggle = (entry: SidebarEntryRef) => {
    const key = sidebarEntryKey(entry);
    setEntries((current) =>
      current.some((item) => sidebarEntryKey(item) === key)
        ? current.filter((item) => sidebarEntryKey(item) !== key)
        : [...current, entry],
    );
  };
  const validDraft =
    !conflict &&
    !atCapacity &&
    !splitChanged &&
    !invalidTarget &&
    (!dialog.sectionId || Boolean(section)) &&
    (!needsTitle || Boolean(trimmedTitle)) &&
    (!editingTitle || trimmedTitle !== section?.title) &&
    (!needsEntries || pendingEntries.length > 0) &&
    (!chooseSection || toNaturalPlacement || Boolean(destination));
  const canSubmit = organization.writable && (Boolean(recovery) || validDraft);
  const originTitle = (entry: SidebarEntryRef) => {
    const from = placement.get(sidebarEntryKey(entry));
    return from && from.id !== (section?.id ?? target) ? from.title : undefined;
  };
  const finish = (createdSectionId?: string) => {
    organization.showDialog(null, dialog);
    organization.setBatch(false);
    if (createdSectionId) onSectionCreated(createdSectionId);
  };
  const submit = async () => {
    if (!canSubmit) return;
    if (dialog.type === "target") {
      if (entries[0]) {
        organization.showDialog(null);
        onTarget(entries[0]);
      }
      return;
    }
    if (recovery) {
      if ((await organization.submit(recovery.request, { dialog })) === "applied")
        finish(savedCreation?.section.id);
      return;
    }
    const mutations: SidebarMutation[] = [];
    let sectionCreated: string | undefined;
    if (creating) {
      sectionCreated = crypto.randomUUID();
      mutations.push({
        type: "create",
        section: { id: sectionCreated, title: trimmedTitle, entries: [] },
      });
      if (pendingEntries.length)
        mutations.push({ type: "move", entries: pendingEntries, sectionId: sectionCreated });
    } else if (editingTitle && section)
      mutations.push({ type: "rename", sectionId: section.id, title: trimmedTitle });
    else if (dialog.type === "dissolve" && section)
      mutations.push({ type: "remove", sectionId: section.id });
    else
      mutations.push({
        type: "move",
        entries: pendingEntries,
        sectionId: destination?.id ?? null,
      });
    // 快速整理框也从打开时的版本提交，避免在其它窗口移动成员后静默采用新位置。
    const outcome = await organization.submit(
      { operationId: crypto.randomUUID(), expectedRevision: baseRevision, mutations },
      { dialog },
    );
    if (outcome === "applied") finish(sectionCreated);
  };
  const heading =
    dialog.type === "create"
      ? "newSection"
      : dialog.type === "target"
        ? managingTarget
          ? "manage"
          : "chooseTarget"
        : dialog.type === "add"
          ? "chooseItems"
          : dialog.type === "edit"
            ? "editSection"
            : dialog.type;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !organization.pending) organization.showDialog(null);
      }}
    >
      <DialogContent
        className="flex max-w-md flex-col gap-4"
        data-testid="sidebar-organization-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Hash className="size-4 text-foreground-subtle" />
            {text(heading)}
          </DialogTitle>
          <DialogDescription>
            {text(dialog.type === "dissolve" ? "dissolveHint" : "placementHint")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {needsTitle ? (
            <label className="space-y-2 text-ui-sm">
              <span>{text("sectionName")}</span>
              <Input
                autoFocus
                disabled={freezeDraft}
                value={title}
                maxLength={80}
                onChange={(event) => setTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.nativeEvent.isComposing &&
                    dialog.type !== "split"
                  )
                    void submit();
                }}
              />
            </label>
          ) : null}
          {dialog.type === "create" ? (
            <p className="text-ui-sm font-medium">{text("optionalSectionItems")}</p>
          ) : null}
          {chooseEntries || chooseSection ? (
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-foreground-subtlest" />
              <Input
                className="pl-9"
                aria-label={text("search")}
                placeholder={text("search")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          ) : null}
          <div
            className="max-h-72 space-y-1 overflow-y-auto"
            role={chooseSection ? "radiogroup" : undefined}
            aria-label={chooseSection ? text("move") : undefined}
          >
            {chooseSection ? (
              <>
                {sections
                  .filter(
                    (item) =>
                      (moveOrigins.size !== 1 || !moveOrigins.has(item.id)) &&
                      item.title.toLowerCase().includes(query.toLowerCase()),
                  )
                  .map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      role="radio"
                      disabled={freezeDraft}
                      aria-checked={target === item.id}
                      onClick={() => setTarget(item.id)}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-ui-base hover:bg-menu-hover focus-visible:ring-2 focus-visible:ring-input-border-focused"
                    >
                      <Hash className="size-4 text-foreground-subtle" />
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      <span className="text-ui-sm text-foreground-subtlest">
                        {item.entries.length}
                      </span>
                      {target === item.id ? <Check className="size-4" /> : null}
                    </button>
                  ))}
                {canReturnToNatural ? (
                  <button
                    type="button"
                    role="radio"
                    disabled={freezeDraft}
                    aria-checked={target === "natural"}
                    onClick={() => setTarget("natural")}
                    className="w-full rounded-lg px-3 py-2 text-left text-ui-base hover:bg-menu-hover"
                  >
                    {text("natural")}
                    {target === "natural" ? <Check className="float-right size-4" /> : null}
                  </button>
                ) : null}
              </>
            ) : null}
            {chooseEntries ? (
              <SidebarOrganizationMemberOptions
                items={catalog}
                selected={selected}
                existingMembers={dialog.type === "add" ? allowed : undefined}
                enabledTargets={choosingTarget ? targetOptions : undefined}
                frozen={freezeDraft}
                originTitle={originTitle}
                onSelect={(ref) => (choosingTarget ? setEntries([ref]) : toggle(ref))}
              />
            ) : null}
            {chooseEntries && (noSectionTargets || !catalog.length) ? (
              <p role="status" className="p-3 text-ui-sm text-foreground-subtle">
                {text(noSectionTargets ? "noSectionTargets" : "noItems")}
              </p>
            ) : null}
          </div>
          {dialog.type === "dissolve" && section ? (
            <div className="rounded-lg bg-surface px-3 py-2 text-ui-sm">
              {section.title} · {section.entries.length}
            </div>
          ) : null}
          {chooseSection ? (
            <Button
              variant="ghost"
              className="justify-start"
              disabled={conflict || freezeDraft}
              onClick={() => organization.showDialog({ type: "create", entries })}
            >
              <Plus className="size-4" />
              {text("createMove")}
            </Button>
          ) : null}
          {pendingEntries.length > 0 && !choosingTarget ? (
            <SidebarOrganizationMemberPreview
              entries={pendingEntries}
              catalog={organization.catalog}
              originTitle={originTitle}
            />
          ) : null}
          {invalidTarget && !noSectionTargets ? (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              {text("invalidSectionTarget")}
            </p>
          ) : null}
          {recovery || atCapacity ? (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              {text(recovery ? "submissionUnconfirmed" : "sectionLimitReached")}
            </p>
          ) : null}
          {conflict ? (
            <div role="status" className="space-y-1 text-ui-sm text-foreground-subtle">
              <p>{text("editConflict")}</p>
              {splitChanged ? <p>{text("splitChanged")}</p> : null}
              <Button
                size="sm"
                variant="outline"
                disabled={Boolean(dialog.sectionId && !section)}
                onClick={() => {
                  if (splitChanged)
                    setEntries((current) =>
                      current.filter((entry) => allowed.has(sidebarEntryKey(entry))),
                    );
                  setBaseRevision(organization.snapshot.revision);
                }}
              >
                {text("reviewPlacement")}
              </Button>
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={organization.pending}
            onClick={() => organization.showDialog(null)}
          >
            {text(recovery ? "closeSubmission" : "cancel")}
          </Button>
          <Button disabled={!canSubmit} onClick={() => void submit()}>
            {text(recovery ? "confirmPreviousSubmission" : "save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
