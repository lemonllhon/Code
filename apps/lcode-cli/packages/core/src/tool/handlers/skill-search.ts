import type { SkillMetadata } from "@lcode/contracts";
const PAGE_SIZE = 5;
const MAX_SUMMARY_CHARS = 128;
const MAX_NAME_BYTES = 192;
const MAX_TERMS = 12;
const SCORE = {
  exactName: 10_000,
  exactCategory: 9_000,
  nameTopic: 800,
  descriptionTopic: 80,
  action: 400,
  namePhrase: 500,
  descriptionPhrase: 200,
  nameTerm: 30,
  categoryTerm: 20,
  descriptionTerm: 10,
};
const STOP_WORD =
  /^(?:a|an|the|is|are|i|you|me|my|we|this|that|it|on|in|at|by|of|to|from|with|for|and|or|can|do|how|please|there|help|use)$/u;

function normalized(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{Script=Han}(?=[a-z0-9])|[a-z0-9](?=\p{Script=Han})/gu, "$& ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function termsOf(query: string) {
  const terms = new Set<string>();
  for (const token of query.split(" ")) {
    if (!token || STOP_WORD.test(token)) continue;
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

// 名称通常是英文，中文描述仅覆盖部分随包技能。只匹配当前可见项的元数据，
// 不把语言别名伪造成可调用名称，也不从用户输入构造正则。
const WEB =
  /网页|网站|浏览器|前端界面|登录页|\b(?:web|websites?|webpages?|browsers?|localhost|login page)\b/u;
const DESKTOP = /桌面|电脑|原生应用|记事本|计算器|\b(?:desktop|computer|notepad|calculator)\b/u;
const SCREENSHOT = /截图|截屏|\b(?:screenshots?|screen capture)\b/u;
const SKILL = /技能|\bskills?\b/u;
const SESSION =
  /会话(?:投影|事件|快照|恢复|状态|时间线)|时间线投影|\b(?:session|projection|timeline|hydration)\b/u;
// 说明常提及其他平台、工具或“this skill”。这些词在说明里需要更明确的用途才可跨语言召回。
const DESCRIPTION_TOPICS = new Map([
  [
    WEB,
    /网页|网站|浏览器|截图|截屏|\b(?:websites?|webpages?|browser (?:automation|control|tests?)|web (?:automation|tests?|frontends?)|screenshot\w*)\b/u,
  ],
  [
    DESKTOP,
    /操作电脑|控制电脑|桌面(?:应用|程序|软件|控制)|原生应用|记事本|计算器|\b(?:native desktop|desktop (?:apps?|applications?|automation|control)|computer (?:control|automation)|notepad|calculator)\b/u,
  ],
  [
    SKILL,
    /技能|\b(?:build|create|edit|author|write|debug|diagnos\w*|improve) (?:\w+ ){0,2}skills?\b|\bskill md\b/u,
  ],
  [
    SESSION,
    /会话|时间线|\b(?:session (?:event|state|projection)|projection|timeline|hydration)\b/u,
  ],
]);
const REACT = /\b(?:react|next js)\b/u;
const HOOK = /钩子|\bhooks?\b/u;
const TOPICS = [
  /插件|\bplugins?\b/u,
  SKILL,
  /命令|\bcommands?\b/u,
  HOOK,
  /\bmcp\b/u,
  /工作流|\b(?:workflows?|createworkflow)\b/u,
  /视频|短片|\b(?:videos?|mp4)\b/u,
  /验收|交付证据|可验证交付|\b(?:acceptance|delivery)\b/u,
  /工具(?:描述|定义|设计|参数|契约|提示词)|优化工具|模型工具|系统提示词|\b(?:agent experience|tool schemas?|toolentry|system prompt|toolsearch)\b/u,
  /导出引用|依赖引用|引用关系|符号引用|未使用的?导出|\b(?:export references?|dep refs|unused exports?|who imports)\b/u,
  SESSION,
  REACT,
];
const DIAGNOSIS =
  /不生效|不显示|没生效|不工作|找不到|失败|报错|异常|排查|调试|诊断|故障|冲突|\b(?:diagnos\w*|debugging|debug|failing|fails?|broken|missing|not working|troubleshoot\w*)\b/u;
const AUTHORING =
  /创建|新建|写|开发|修改|更新|编辑|制作|\b(?:creat(?:e|or|ing)|build|writ(?:e|ing)|author|edit|develop|update|modify)\b/u;
const BROWSING = /\bbrowser\b|浏览器/u;
const TESTING = /测试|验证|检查|验收|黑盒|\b(?:tests?|tester|testing|verify|check|qa)\b/u;

// “修改后的插件不生效”应优先看故障对象。网页操作与黑盒测试共享对象但意图不同。
function queryAction(query: string, web: boolean) {
  if (DIAGNOSIS.test(query)) return DIAGNOSIS;
  if (web) return TESTING.test(query) ? TESTING : BROWSING;
  return AUTHORING.test(query) ? AUTHORING : undefined;
}

function queryFeatures(query: string) {
  const topics = TOPICS.filter(
    (topic) => topic.test(query) && !(topic === HOOK && REACT.test(query)),
  );
  const desktop = DESKTOP.test(query);
  const web = WEB.test(query) || (!desktop && SCREENSHOT.test(query));
  if (desktop) topics.push(DESKTOP);
  if (web) topics.push(WEB);
  return {
    query,
    terms: termsOf(query),
    topics,
    descriptionTopics: topics.map((topic) => DESCRIPTION_TOPICS.get(topic) ?? topic),
    action: queryAction(query, web),
  };
}

function includesTerm(value: string, term: string) {
  // 英文短词按边界匹配，否则 edit 会命中 credits，UI 会命中 build。
  if (/\p{Script=Han}/u.test(term)) return value.includes(term);
  return (" " + value + " ").includes(" " + term + " ");
}

function rank(item: SkillMetadata, features: ReturnType<typeof queryFeatures>) {
  const { query, terms, topics, descriptionTopics, action } = features;
  const name = normalized(item.name);
  const full = item.qualifiedName ? normalized(item.qualifiedName) : name;
  if (query === full || query === name) return SCORE.exactName;
  const category = item.searchCategories?.map(normalized) ?? [];
  if (category.includes(query)) return SCORE.exactCategory;
  const text = normalized(item.description + " " + (item.whenToUse ?? ""));
  const nameHit = includesTerm(full, query);
  const textHit = includesTerm(text, query);
  const nameTopic = topics.some((topic) => topic.test(name));
  const textTopic = !nameTopic && descriptionTopics.some((topic) => topic.test(text));
  // 共同分类和故障片段曾让“钩子不生效”只召回技能诊断。对象明确时先验证相关性。
  if (topics.length && !nameTopic && !textTopic && !nameHit && !textHit) return 0;
  let points = nameHit ? SCORE.namePhrase : textHit ? SCORE.descriptionPhrase : 0;
  if (nameTopic || textTopic) {
    points += nameTopic ? SCORE.nameTopic : SCORE.descriptionTopic;
    if (action?.test(name)) points += SCORE.action;
  }
  for (const term of terms) {
    if (includesTerm(full, term)) points += SCORE.nameTerm;
    else if (!topics.length && category.some((value) => includesTerm(value, term)))
      points += SCORE.categoryTerm;
    else if (includesTerm(text, term)) points += SCORE.descriptionTerm;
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
  const features = queryFeatures(query);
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
      const score = rank(item, features);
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
