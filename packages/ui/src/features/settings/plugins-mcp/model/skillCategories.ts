import {
  SKILL_CATEGORY_LABELS,
  SKILL_BUILTIN_CATEGORY_IDS,
  resolveSkillCategoryId,
  type SkillCategory,
  type Locale,
  type SkillSummary,
} from "@lcode/shared";
import { groupSkillsByPlugin } from "../pluginManagedResourceGroups.js";
import { resolveSkillDisplayDescription } from "./builtinSkillI18n.js";

export function projectSkillLibrary(
  input: SkillSummary[],
  custom: SkillCategory[],
  locale: Locale,
  query: string,
  categoryId: string | null,
) {
  const builtin: SkillCategory[] = SKILL_BUILTIN_CATEGORY_IDS.map((id) => ({
    id,
    name: SKILL_CATEGORY_LABELS[id][locale],
  }));
  const categories = [
    ...builtin.filter((c) => c.id !== "uncategorized"),
    ...custom,
    ...builtin.filter((c) => c.id === "uncategorized"),
  ];
  const groups = categories.map((item) => ({ ...item, skills: [] as SkillSummary[] }));
  const byId = new Map(groups.map((group) => [group.id, group]));
  const selectedId = categoryId && byId.has(categoryId) ? categoryId : null;
  const needle = query.trim().toLowerCase();
  const { local, plugin } = groupSkillsByPlugin(input, "");
  const skills: SkillSummary[] = [];
  let total = 0;
  for (const skill of [...local, ...plugin]) {
    const group = byId.get(resolveSkillCategoryId(skill, custom));
    if (!group) continue;
    if (
      needle &&
      ![
        skill.name,
        skill.description,
        skill.pluginName,
        resolveSkillDisplayDescription(skill, locale),
        group.name,
      ].some((text) => text?.toLowerCase().includes(needle))
    )
      continue;
    group.skills.push(skill);
    total++;
    if (!selectedId || selectedId === group.id) skills.push(skill);
  }
  return {
    builtin,
    custom,
    selectedId,
    skills,
    count: skills.length,
    total,
    groups: groups.filter(
      (group) => group.skills.length || group.id === selectedId || group.id.startsWith("custom:"),
    ),
    searching: !!needle,
  };
}
export type SkillLibraryProjection = ReturnType<typeof projectSkillLibrary>;
