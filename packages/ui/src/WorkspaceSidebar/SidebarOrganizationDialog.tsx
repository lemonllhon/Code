import { useState } from "react";
import { Check, Hash, Plus, Search } from "lucide-react";
import { sidebarEntryKey, type SidebarEntryRef, type SidebarMutation } from "@lcode/shared";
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
import { SidebarMemberLabel } from "./SidebarMemberLabel.js";
import { SidebarSectionEditor } from "./SidebarSectionEditor.js";

export function SidebarOrganizationDialog({
  onTarget,
  onSectionCreated,
}: {
  onTarget(entry: SidebarEntryRef): void;
  onSectionCreated(id: string): void;
}) {
  const organization = useSidebarOrganization();
  const dialog = organization?.dialog;
  if (!dialog || !organization) return null;
  if (dialog.type === "edit") return <SidebarSectionEditor key={dialog.sectionId} />;
  return (
    <OrganizationDialogContent
      key={`${dialog.type}:${dialog.sectionId ?? ""}`}
      onTarget={onTarget}
      onSectionCreated={onSectionCreated}
    />
  );
}
function OrganizationDialogContent({
  onTarget,
  onSectionCreated,
}: {
  onTarget(entry: SidebarEntryRef): void;
  onSectionCreated(id: string): void;
}) {
  const organization = useSidebarOrganization()!;
  const dialog = organization.dialog!;
  const text = useSidebarText();
  const section = organization.snapshot.sections.find((item) => item.id === dialog.sectionId);
  const [title, setTitle] = useState(dialog.type === "rename" ? (section?.title ?? "") : "");
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("");
  const [entries, setEntries] = useState<SidebarEntryRef[]>(dialog.entries ?? []);
  const needsTitle = ["create", "rename", "split"].includes(dialog.type);
  const chooseEntries = ["create", "add", "split", "target"].includes(dialog.type);
  const moving = dialog.type === "move";
  const assigningSection = moving || dialog.type === "add";
  const chooseSection = moving || (dialog.type === "add" && !dialog.sectionId);
  const needsEntries = moving || (chooseEntries && dialog.type !== "create");
  const [baseRevision, setBaseRevision] = useState(organization.snapshot.revision);
  const choosingTarget = dialog.type === "target";
  const managingTarget = choosingTarget && dialog.purpose === "manage";
  const conflict = !choosingTarget && baseRevision !== organization.snapshot.revision;
  const toNaturalPlacement = moving && target === "natural";
  const destination = toNaturalPlacement
    ? undefined
    : (section ?? organization.snapshot.sections.find((item) => item.id === target));
  const allowed = new Set((assigningSection ? destination : section)?.entries.map(sidebarEntryKey));
  const placement = new Map(
    organization.snapshot.sections.flatMap((group) =>
      group.entries.map((entry) => [sidebarEntryKey(entry), group] as const),
    ),
  );
  // 必须先从完整选择归并父子，再按目标过滤；否则已在目标的父容器会先被滤掉，导致自然会话被拆出。
  const moveEntries = moving
    ? normalizeSidebarMoveSelection(entries, organization.snapshot, organization.catalog)
    : entries;
  const moveOrigins = new Set(
    moving ? moveEntries.map((entry) => placement.get(sidebarEntryKey(entry))?.id) : [],
  );
  const canReturnToNatural = Array.from(moveOrigins).some((id) => id !== undefined);
  // 添加与移动只追加目标尚未包含的条目；返回自然位置只移除显式放置。
  const pendingEntries = assigningSection
    ? moveEntries.filter((entry) => {
        const key = sidebarEntryKey(entry);
        return toNaturalPlacement ? placement.has(key) : !allowed.has(key);
      })
    : entries;
  const options = organization.catalog.filter((item) => {
    const inSection = allowed.has(sidebarEntryKey(item.ref));
    if (dialog.type === "add" && inSection) return false;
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
  const catalogByKey = new Map(
    organization.catalog.map((item) => [sidebarEntryKey(item.ref), item]),
  );
  const targetOptions = choosingTarget
    ? new Set(
        options
          .filter((item) => managingTarget || item.available === true)
          .map((item) => sidebarEntryKey(item.ref)),
      )
    : new Set<string>();
  const selected = new Set(pendingEntries.map(sidebarEntryKey));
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
  const canSubmit =
    organization.writable &&
    !conflict &&
    !splitChanged &&
    !invalidTarget &&
    (!dialog.sectionId || Boolean(section)) &&
    (!needsTitle || Boolean(title.trim())) &&
    (!needsEntries || pendingEntries.length > 0) &&
    (!chooseSection || toNaturalPlacement || Boolean(destination));
  const originTitle = (entry: SidebarEntryRef) => {
    const from = placement.get(sidebarEntryKey(entry));
    return from && from.id !== (section?.id ?? target) ? from.title : undefined;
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
    const mutations: SidebarMutation[] = [];
    let createdSectionId: string | undefined;
    if (dialog.type === "rename" && section)
      mutations.push({ type: "rename", sectionId: section.id, title: title.trim() });
    else if (dialog.type === "dissolve" && section)
      mutations.push({ type: "remove", sectionId: section.id });
    else if (dialog.type === "create" || dialog.type === "split") {
      const id = crypto.randomUUID();
      createdSectionId = id;
      mutations.push({ type: "create", section: { id, title: title.trim(), entries: [] } });
      if (entries.length) mutations.push({ type: "move", entries, sectionId: id });
    } else
      mutations.push({
        type: "move",
        entries: pendingEntries,
        sectionId: destination?.id ?? null,
      });
    // 快速整理框也从打开时的版本提交，避免在其它窗口移动成员后静默采用新位置。
    if (await organization.run(mutations, true, false, baseRevision)) {
      organization.showDialog(null, dialog);
      organization.setBatch(false);
      if (createdSectionId) onSectionCreated(createdSectionId);
    }
  };
  const heading =
    dialog.type === "create"
      ? "newSection"
      : dialog.type === "target"
        ? dialog.purpose === "manage"
          ? "manage"
          : "chooseTarget"
        : dialog.type === "add"
          ? "chooseItems"
          : dialog.type === "move"
            ? "move"
            : dialog.type === "split"
              ? "split"
              : dialog.type === "dissolve"
                ? "dissolve"
                : "rename";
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
                {organization.snapshot.sections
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
            {chooseEntries
              ? catalog.map((item) => {
                  const key = sidebarEntryKey(item.ref);
                  return (
                    <button
                      type="button"
                      key={key}
                      role="checkbox"
                      disabled={choosingTarget && !targetOptions.has(key)}
                      aria-checked={selected.has(key)}
                      onClick={() => {
                        if (dialog.type === "target") setEntries([item.ref]);
                        else toggle(item.ref);
                      }}
                      className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-ui-base hover:bg-menu-hover focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:opacity-40"
                    >
                      <SidebarMemberLabel
                        item={item}
                        fromSection={choosingTarget ? undefined : originTitle(item.ref)}
                      />
                      {selected.has(key) ? <Check className="size-4 shrink-0" /> : null}
                    </button>
                  );
                })
              : null}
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
              disabled={conflict || organization.pending}
              onClick={() => organization.showDialog({ type: "create", entries })}
            >
              <Plus className="size-4" />
              {text("createMove")}
            </Button>
          ) : null}
          {pendingEntries.length > 0 && !choosingTarget ? (
            <div className="space-y-1 text-ui-sm text-foreground-subtle">
              <p>
                {text("selected")} {pendingEntries.length}
              </p>
              <ul
                className="max-h-24 space-y-1 overflow-y-auto"
                data-testid="sidebar-member-selection"
              >
                {pendingEntries.map((entry) => {
                  const key = sidebarEntryKey(entry);
                  const item = catalogByKey.get(key);
                  const from = originTitle(entry);
                  return (
                    <li key={key} className="flex flex-wrap gap-x-1">
                      <span>{item?.label ?? key}</span>
                      {from ? (
                        <span>
                          · {text("fromSection")} {from}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {pendingEntries.length > 1 ? <p>{text("selectedHint")}</p> : null}
            </div>
          ) : null}
          {invalidTarget && !noSectionTargets ? (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              {text("invalidSectionTarget")}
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
            {text("cancel")}
          </Button>
          <Button disabled={!canSubmit} onClick={() => void submit()}>
            {text("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
