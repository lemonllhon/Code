import type { SkillMetadata } from "@lcode/contracts";
const PAGE_SIZE = 5;
const MAX_SUMMARY_CHARS = 128;
const MAX_NAME_BYTES = 192;
const MAX_TERMS = 12;

function normalized(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function termsOf(query: string) {
  const terms = new Set<string>();
  for (const token of query.split(" ")) {
    if (!token) continue;
    terms.add(token);
    // 中文输入常不分词。保留完整短语优先级，再用相邻双字匹配动作和对象。
    if (/^\p{Script=Han}{3,}$/u.test(token)) {
      const chars = Array.from(token);
      for (let i = 1; i < chars.length && terms.size < MAX_TERMS; i++)
        terms.add(chars.slice(i - 1, i + 1).join(""));
    }
    if (terms.size >= MAX_TERMS) break;
  }
  return [...terms];
}

function rank(item: SkillMetadata, query: string, terms: readonly string[]) {
  const name = normalized(item.name);
  const full = normalized(item.qualifiedName ?? item.name);
  if (query === full || query === name) return 10000;
  const category = item.searchCategories?.map(normalized) ?? [];
  const text = normalized(item.description + " " + (item.whenToUse ?? ""));
  let points = category.includes(query)
    ? 500
    : full.includes(query)
      ? 300
      : text.includes(query)
        ? 200
        : 0;
  for (const token of terms) {
    if (full.includes(token)) points += 30;
    else if (category.some((value) => value.includes(token))) points += 20;
    else if (text.includes(token)) points += 10;
  }
  return points;
}

function shortDescription(value: string) {
  const clean = value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  const chars = Array.from(clean.slice(0, MAX_SUMMARY_CHARS * 2 + 2));
  if (chars.length <= MAX_SUMMARY_CHARS) return clean;
  return chars.slice(0, MAX_SUMMARY_CHARS - 1).join("") + "…";
}

export function searchOnDemandSkills(
  skills: readonly SkillMetadata[],
  keywords: string,
  offset = 0,
): string {
  const query = normalized(keywords);
  const terms = termsOf(query);
  const counts = new Map<string, number>();
  // 加载器会同时匹配裸名与限定名。必须先对全部可见项判歧义，不能先排除仅手动的同名项。
  for (const item of skills) {
    for (const key of new Set([item.name, item.qualifiedName])) {
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const candidates: { skill: string; item: SkillMetadata; score: number }[] = [];
  if (query)
    for (const item of skills) {
      if (!item.policy?.onDemand || item.policy.allowImplicitInvocation !== false) continue;
      const skill = item.qualifiedName ?? item.name;
      if (
        counts.get(skill) !== 1 ||
        Buffer.byteLength(JSON.stringify(skill)) > MAX_NAME_BYTES ||
        /[\p{Cc}\p{Cf}\\/]/u.test(skill) ||
        !skill.trim() ||
        skill.trim() !== skill
      )
        continue;
      const score = rank(item, query, terms);
      if (score > 0) candidates.push({ skill, item, score });
    }
  candidates.sort(
    (a, b) => b.score - a.score || (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0),
  );
  const matches = candidates
    .slice(offset, offset + PAGE_SIZE)
    .map(({ skill, item }) => ({ skill, description: shortDescription(item.description) }));
  const next = offset + matches.length;
  return JSON.stringify({ matches, ...(next < candidates.length ? { nextOffset: next } : {}) });
}
