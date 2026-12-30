import { FolderInput, ChevronDown } from "lucide-react";
import { resolveSkillCategoryId, type SkillSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { SkillCategoryFormProps } from "./SkillCategoryNameField.js";

type Props = Pick<SkillCategoryFormProps, "custom" | "builtin"> & {
  skill: SkillSummary;
  onSave?: SkillCategoryFormProps["onSave"];
  showLabel?: boolean;
  detail?: boolean;
};
export function SkillCategoryMenu({ skill, custom, builtin, onSave, showLabel, detail }: Props) {
  const { intl } = useLCodeIntl();
  const choices = [...custom, ...builtin];
  const label = (id: string) => choices.find((item) => item.id === id)?.name ?? id;
  const category = label(resolveSkillCategoryId(skill, custom));
  const automatic = label(resolveSkillCategoryId({ name: skill.name }, custom));
  if (!onSave)
    return showLabel ? (
      <span className="truncate text-ui-sm text-foreground-subtle">{category}</span>
    ) : null;
  const title = intl.formatMessage(
    { id: "settings.skillCategories.move" },
    { name: skill.name, category },
  );
  const assign = async (value: string) => {
    const categoryId = value === "auto" ? null : value;
    if (categoryId === (skill.categoryId ?? null)) return;
    const error = await onSave({ type: "assign", skillId: skill.id, categoryId });
    toast(
      error ??
        intl.formatMessage(
          { id: "settings.skillCategories.moved" },
          { name: skill.name, category: categoryId ? label(categoryId) : automatic },
        ),
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={showLabel ? "outline" : "ghost"}
          size={showLabel ? "sm" : "icon-sm"}
          className={
            showLabel
              ? "min-w-0 max-w-40 pointer-coarse:min-h-10"
              : "shrink-0 text-foreground-subtle pointer-coarse:size-10"
          }
          aria-label={title}
          title={title}
          data-testid={detail ? "skill-category-detail" : "skill-category-select-" + skill.name}
        >
          {showLabel ? (
            <>
              <span className="truncate">{category}</span>
              <ChevronDown aria-hidden="true" />
            </>
          ) : (
            <FolderInput aria-hidden="true" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={10}>
        <DropdownMenuRadioGroup
          value={skill.categoryId ?? "auto"}
          onValueChange={(value) => void assign(value)}
        >
          <DropdownMenuRadioItem value="auto" className="flex-wrap">
            {intl.formatMessage({ id: "settings.skillForms.auto" })}
            <span className="text-ui-xs text-foreground-subtle">{automatic}</span>
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          {choices.map((item) => (
            <DropdownMenuRadioItem key={item.id} value={item.id}>
              <span className="break-all">{item.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
