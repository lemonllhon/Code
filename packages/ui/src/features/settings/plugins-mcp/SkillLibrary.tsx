import { useState, type ReactNode } from "react";
import {
  Blocks,
  BookOpen,
  ChevronRight,
  Code2,
  FileText,
  Folder,
  FolderCog,
  Layers,
  ListChecks,
  Monitor,
  Palette,
  Puzzle,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { SkillBuiltinCategoryId, SkillSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/shared/lib/utils.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsResourceList } from "@/features/settings/shell/SettingsResourceGroup.js";
import { PluginInstallEmptyState, PluginSearchEmptyState } from "./PluginInstallEmptyState.js";
import { groupScopedSkillsBySource } from "./pluginCapabilityProjection.js";
import type { SkillLibraryProjection } from "./model/skillCategories.js";

const icons: Record<SkillBuiltinCategoryId, LucideIcon> = {
  development: Code2,
  verification: ListChecks,
  planning: Workflow,
  automation: Monitor,
  documents: FileText,
  media: Palette,
  extensions: Blocks,
  guide: BookOpen,
  uncategorized: Folder,
};
function SkillGroup({
  id,
  title,
  Icon,
  skills,
  renderRow,
}: {
  id: string;
  title: string;
  Icon: LucideIcon;
  skills: SkillSummary[];
  renderRow: (skill: SkillSummary) => ReactNode;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="min-w-0 space-y-2" data-testid={"skill-group-" + id}>
      <h3 className="min-w-0">
        <button
          type="button"
          className="flex min-h-8 w-full items-center gap-2 rounded-md pointer-coarse:min-h-10 text-ui-base font-medium text-foreground hover:text-foreground-subtle focus-visible:ring-2 focus-visible:ring-input-border-focused"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
          <span className="truncate" title={title}>
            {title}
          </span>
          <span className="rounded-md border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs font-normal tabular-nums text-foreground-subtle">
            {skills.length}
          </span>
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3.5 shrink-0 text-foreground-subtle", open && "rotate-90")}
          />
        </button>
      </h3>
      {open && (
        <SettingsResourceList items={skills} getKey={(skill) => skill.id} renderItem={renderRow} />
      )}
    </section>
  );
}

interface Props {
  library: SkillLibraryProjection;
  bySource: boolean;
  setBySource: (bySource: boolean) => void;
  onFilter: (id: string | null) => void;
  onManage?: () => void;
  actions: ReactNode;
  renderRow: (skill: SkillSummary) => ReactNode;
  sourceLabel: (skill: SkillSummary) => string;
}
export function SkillLibrary({
  library,
  bySource,
  setBySource,
  onFilter,
  onManage,
  actions,
  renderRow,
  sourceLabel,
}: Props) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: "settings.skillCategories." + key });
  const [expanded, setExpanded] = useState(false);
  const { groups, skills, count, total, selectedId, searching } = library;
  const sections = bySource
    ? groupScopedSkillsBySource(
        skills,
        intl.formatMessage({ id: "settings.plugin.skills.installed" }),
      ).map((group) => ({
        id: group.id,
        title:
          group.source === "plugin" && group.skills[0] ? sourceLabel(group.skills[0]) : group.label,
        skills: group.skills,
        Icon: group.source === "plugin" ? Puzzle : Layers,
      }))
    : groups
        .filter((group) => group.skills.length && (!selectedId || selectedId === group.id))
        .map((group) => ({
          id: group.id,
          title: group.name,
          skills: group.skills,
          Icon: icons[group.id as SkillBuiltinCategoryId] ?? Folder,
        }));
  function filter(id: string | null, label: string, n: number) {
    const active = selectedId === id;
    return (
      <button
        key={id ?? "all"}
        type="button"
        data-testid={"skill-filter-" + (id ?? "all")}
        aria-pressed={active}
        onClick={() => onFilter(id)}
        className={cn(
          "inline-flex min-h-7 pointer-coarse:min-h-10 min-w-0 max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-ui-sm focus-visible:ring-2 focus-visible:ring-input-border-focused",
          active
            ? "border-foreground/20 bg-foreground/10 font-medium text-foreground"
            : "border-border bg-card text-foreground-subtle hover:bg-hover hover:text-foreground",
        )}
      >
        <span className="truncate" title={label}>
          {label}
        </span>
        <span className="text-ui-xs tabular-nums opacity-80">{n}</span>
      </button>
    );
  }
  return (
    <div className="min-w-0 space-y-4">
      <div
        data-skills-plugin-direct-actions="true"
        className="flex min-w-0 flex-wrap items-center justify-between gap-2"
      >
        <div
          role="group"
          aria-label={t("groupBy")}
          className="inline-flex rounded-lg border border-border bg-surface p-0.5"
        >
          {[false, true].map((source) => (
            <button
              type="button"
              key={String(source)}
              data-testid={"skill-by-" + (source ? "source" : "category")}
              aria-pressed={bySource === source}
              className={cn(
                "flex min-h-7 pointer-coarse:min-h-10 items-center gap-1.5 rounded-md px-2.5 text-ui-sm focus-visible:ring-2 focus-visible:ring-input-border-focused",
                bySource === source
                  ? "bg-card font-medium text-foreground shadow-xs"
                  : "text-foreground-subtle hover:text-foreground",
              )}
              onClick={() => setBySource(source)}
            >
              {source ? (
                <Layers className="size-3.5" aria-hidden="true" />
              ) : (
                <Folder className="size-3.5" aria-hidden="true" />
              )}
              {t(source ? "bySource" : "byCategory")}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 @max-md:contents">
          {onManage && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="pointer-coarse:min-h-10 @max-md:px-2"
              aria-label={intl.formatMessage({ id: "settings.skillForms.manage" })}
              data-testid="skill-categories-manage"
              onClick={onManage}
            >
              <FolderCog data-icon="inline-start" aria-hidden="true" />
              <span className="hidden @md:inline">
                {intl.formatMessage({ id: "settings.skillForms.manage" })}
              </span>
              <span className="@md:hidden">{t("manageShort")}</span>
            </Button>
          )}
          <div className="@max-md:w-full @max-md:[&>div]:justify-between @max-md:[&_button]:min-h-10 @max-md:[&_button]:min-w-10">
            {actions}
          </div>
        </div>
      </div>
      {!onManage && <p className="text-ui-sm text-foreground-subtle">{t("readOnly")}</p>}
      {(groups.length > 0 || selectedId) && (
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {filter(null, t("all"), total)}
          {groups
            .filter((group, index) => expanded || index < 8 || group.id === selectedId)
            .map((group) => filter(group.id, group.name, group.skills.length))}
          {groups.length > 8 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {t(expanded ? "less" : "showMore")}
            </Button>
          )}
        </div>
      )}
      {count === 0 ? (
        searching || selectedId ? (
          <PluginSearchEmptyState
            label={
              searching
                ? intl.formatMessage({ id: "settings.plugin.skills.searchEmpty" })
                : t("empty")
            }
          />
        ) : (
          <PluginInstallEmptyState
            actions={null}
            title={intl.formatMessage({ id: "settings.plugin.skills.emptyInstalledTitle" })}
            description={intl.formatMessage({
              id: "settings.plugin.skills.emptyInstalledDescription",
            })}
          />
        )
      ) : (
        sections.map((group) => (
          <SkillGroup
            key={JSON.stringify([group.id, selectedId, searching])}
            {...group}
            renderRow={renderRow}
          />
        ))
      )}
    </div>
  );
}
