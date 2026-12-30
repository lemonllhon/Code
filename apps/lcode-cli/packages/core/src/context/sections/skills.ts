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
  // 先按使用策略过滤再格式化，避免预算降级到 names-only 时泄漏仅手动技能名称和路径。
  const skills = options.outcome.skills.filter(isImplicitSkill);
  if (skills.length === 0) {
    return null;
  }

  const content = buildSkillsContent(
    skills,
    options.metadataBudget ?? DEFAULT_SKILL_METADATA_BUDGET,
  );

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

function buildSkillsContent(skills: SkillMetadata[], budget: number): string {
  const lines = [
    "Available Skill names. Load each before its applicable operation; explicit prerequisites and test design take precedence.",
    "",
  ];

  const sortedSkills = [...skills].sort((a, b) =>
    skillDisplayName(a).localeCompare(skillDisplayName(b)),
  );
  const skillLines = sortedSkills.map((skill) => formatSkillLine(skill, MAX_DESCRIPTION_CHARS));
  const full = [...lines, ...skillLines].join("\n");
  if (full.length <= budget) {
    return full;
  }

  const namesOnly = sortedSkills.map((skill) => `- ${skillCatalogName(skill)}`);
  return [...lines, ...namesOnly].join("\n");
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
