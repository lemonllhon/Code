import { SKILL_MODE_HEADERS, type EnabledSkillUsageMode } from "./skill-usage-mode.js";

/** Agent 的默认 SKILL.md 读取上限，包含头部与换行。 */
export const MAX_SKILL_MARKDOWN_BYTES = 100_000;

interface SkillMarkdownInput {
  name: string;
  description: string;
  body: string;
  mode: EnabledSkillUsageMode;
}

/** 调用方先通过技能创建 schema 校验名称、单行描述和正文。 */
export function buildSkillMarkdown(input: SkillMarkdownInput): string {
  // Agent 只剥离最外层引号，不反转义 YAML。混用引号与反斜线时保留字面量，
  // 纯 --- 则必须加引号，避免被 Agent 识别成头部结束标志。
  const description = input.description.trim();
  const value = !description.includes("'")
    ? `'${description}'`
    : !/["\\]/u.test(description)
      ? `"${description}"`
      : `|-\n  ${description}`;
  const mode = SKILL_MODE_HEADERS[input.mode];
  return `---\nname: "${input.name}"\ndescription: ${value}\n${mode}---\n\n${input.body}\n`;
}

export function skillMarkdownBytes(input: SkillMarkdownInput): number {
  return new TextEncoder().encode(buildSkillMarkdown(input)).byteLength;
}
