// ============================================================
// Skills Section Builder
// ============================================================

import type { SkillLoadOutcome, SkillMetadata } from "@lcode/contracts";
import type { ContextSection } from "../types.js";
import { estimateTokens } from "../utils.js";

const DEFAULT_SKILL_METADATA_BUDGET = 20_000;
const MAX_DESCRIPTION_CHARS = 250;

interface SkillsSectionOptions {
  outcome: SkillLoadOutcome;
  metadataBudget?: number;
}

export function isImplicitSkill(skill: SkillMetadata): boolean {
  return skill.policy?.allowImplicitInvocation !== false;
}

export function buildSkillsSection(options: SkillsSectionOptions): ContextSection | null {
  const rows = projectSkillCatalog(options.outcome.skills, options.metadataBudget);
  if (!rows.length) return null;
  const content = [CATALOG_HEADING, ...rows.map(({ line }) => line)].join("\n");

  return {
    name: "Skills",
    source: "skills",
    injectionTarget: "meta_user",
    cacheHint: "dynamic",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}

const CATALOG_HEADING =
  "Available Skill names. Load each before its applicable operation; explicit prerequisites and test design take precedence.\n";

/** 用量明细与模型共用过滤及降级结果，避免按需、仅手动和未展示的路径产生虚假目录开销。 */
export function projectSkillCatalog(
  skills: readonly SkillMetadata[],
  budget = DEFAULT_SKILL_METADATA_BUDGET,
) {
  const rows = skills
    .filter(isImplicitSkill)
    .sort((a, b) => skillDisplayName(a).localeCompare(skillDisplayName(b)))
    .map((skill) => ({ skill, line: formatSkillLine(skill, MAX_DESCRIPTION_CHARS) }));
  const fullLength = rows.reduce((sum, row) => sum + row.line.length + 1, CATALOG_HEADING.length);
  if (fullLength > budget) {
    for (const row of rows) row.line = `- ${skillCatalogName(row.skill)}`;
  }
  return rows;
}

function formatSkillLine(skill: SkillMetadata, maxDescriptionChars: number): string {
  const description = skill.whenToUse
    ? `${skill.description} - ${skill.whenToUse}`
    : skill.description;
  const trimmed =
    description.length > maxDescriptionChars
      ? `${description.slice(0, maxDescriptionChars - 1)}...`
      : description;
  // 目录只负责发现；Skill 返回准确的基准目录和完整正文，绝对路径无需在每轮重复。
  return `- ${skillCatalogName(skill)}: ${trimmed}`;
}

function skillDisplayName(skill: SkillMetadata): string {
  return skill.qualifiedName ?? skill.name;
}

function skillCatalogName(skill: SkillMetadata): string {
  const name = skillDisplayName(skill);
  return name !== skill.name ? `${name} (alias: ${skill.name})` : name;
}
