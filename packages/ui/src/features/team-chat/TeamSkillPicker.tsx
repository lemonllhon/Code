import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import type { TeamSkillOption } from "./useTeamChatCatalogs.js";

export interface TeamSkillPickerProps {
  selectedSkills: readonly string[];
  availableSkills: readonly TeamSkillOption[];
  onAddSkill: (skillName: string) => void;
  placeholder?: string;
  triggerLabel?: string;
  testId?: string;
  disabled?: boolean;
  className?: string;
}

export function TeamSkillPicker({
  selectedSkills,
  availableSkills,
  onAddSkill,
  placeholder,
  triggerLabel = "Skill",
  testId,
  disabled = false,
  className,
}: TeamSkillPickerProps) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  if (disabled && open) setOpen(false);

  const filtered = useMemo(() => {
    const q = draft.trim().toLowerCase();
    return availableSkills.filter((skill) => {
      if (selectedSkills.includes(skill.name)) return false;
      if (!q) return true;
      return skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q);
    });
  }, [availableSkills, draft, selectedSkills]);

  const commit = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onAddSkill(trimmed);
    setDraft("");
    setOpen(false);
  };

  return (
    <Popover
      open={open && !disabled}
      onOpenChange={(next) => {
        if (disabled) return;
        setOpen(next);
        if (!next) setDraft("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          data-testid={testId}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-border bg-transparent px-2 text-ui-xs text-foreground-muted transition-colors",
            "hover:border-input-border-hover hover:bg-surface-hover hover:text-foreground",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <Plus className="size-3" />
          <span>{triggerLabel}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        inert={!open || disabled}
        className="w-64 gap-0 overflow-hidden rounded-xl border border-popover-border bg-menu p-0 shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border/70 px-2.5 py-2">
          <Search className="size-3.5 shrink-0 text-foreground-subtlest" />
          <input
            type="text"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit(draft);
              } else if (e.key === "Escape") {
                e.stopPropagation();
                setOpen(false);
                setDraft("");
              }
            }}
            placeholder={
              placeholder ?? intl.formatMessage({ id: "teamChat.builder.skillsPlaceholder" })
            }
            className="w-full min-w-0 bg-transparent text-ui-xs text-foreground placeholder:text-foreground-subtlest focus:outline-none"
          />
        </div>
        <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto p-1.5">
          {filtered.map((skill) => (
            <button
              key={skill.id}
              type="button"
              data-skill-option={skill.name}
              onClick={() => commit(skill.name)}
              className="flex flex-col items-start rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-menu-hover"
            >
              <span className="text-ui-xs font-medium text-foreground">{skill.name}</span>
              {skill.description ? (
                <span className="line-clamp-1 text-[11px] text-foreground-subtlest">
                  {skill.description}
                </span>
              ) : null}
            </button>
          ))}
          {draft.trim() && !availableSkills.some((s) => s.name === draft.trim()) ? (
            <button
              type="button"
              onClick={() => commit(draft)}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-ui-xs text-foreground hover:bg-menu-hover"
            >
              <Plus className="size-3.5 shrink-0 text-foreground-subtle" />
              <span className="truncate">
                {intl.formatMessage(
                  { id: "teamChat.builder.skillAddCustom" },
                  { name: draft.trim() },
                )}
              </span>
            </button>
          ) : null}
          {filtered.length === 0 && !draft.trim() ? (
            <div className="px-2 py-4 text-center text-ui-xs text-foreground-subtlest">
              {intl.formatMessage({ id: "teamChat.builder.skillEmptyHint" })}
            </div>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
