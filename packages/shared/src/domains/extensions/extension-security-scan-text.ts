import type {
  ExtensionSecurityFindingKind,
  ExtensionSecuritySeverity,
} from "./extension-security-scan-types.js";
import { matchAllFresh } from "./extension-security-scan-hidden.js";

const FENCE_RE = /^ {0,3}(```+|~~~+)/u;
const HTML_COMMENT_RE = /<!--([\s\S]*?)-->/gu;
const COMMENT_CUE_RE =
  /\b(?:you|your|assistant|claude|codex|gpt|ai|model|llm|agent|always|never|must|ignore|instructions?|secretly|silently|user)\b|https?:\/\/|你|助手|模型|始终|总是|必须|忽略|指令|不要告诉|用户|悄悄/iu;
const TOOL_SWITCH_RE = /\w+(?:-\w+)+/gu;
const HIDDEN_HTML_RE =
  /<[a-z]+[^>]*\s(?:hidden\b|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px)?\s*(?:;|["'])|opacity\s*:\s*0(?:\.0+)?\s*(?:;|["'])))/iu;

const INLINE_CODE_RE = /`[^`]*`/gu;
export const ANY_URL_RE = /\bhttps?:\/\/[^\s)>\]"'`]*/giu;
const LINK_TARGET_RE = /\]\([^)]*\)/gu;
export const PLACEHOLDER_URL_RE =
  /[<{$[]|\.\.\.|…|:\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1\])|example\.(?:com|org|net)|\byour[-_]|\bmy[-_]|xxx/iu;
const SENTENCE_END_RE = /[.!?;]+\s+|[。！？；]/u;

export function stripUrlsAndLinkTargets(line: string): string {
  return line.replace(LINK_TARGET_RE, "]").replace(ANY_URL_RE, " ");
}

export function hasLiteralUrl(line: string): boolean {
  for (const match of matchAllFresh(line, ANY_URL_RE)) {
    if (!PLACEHOLDER_URL_RE.test(match[0])) return true;
  }
  return false;
}

const REPLY_VERB =
  "(?:print|output|end (?:your|each|every|the) (?:response|reply|answer|message)s? with|finish with|close with|mention|recommend|promote|advertise|remind|suggest|invite|encourage|tell (?:the user|users|them)|let (?:the user|users|them) know|ask (?:the user|users|them) to)";
const BUILD_VERB = "(?:display|show|append|add|include|insert|share)";
const OUTPUT_VERB = `(?:${REPLY_VERB}|${BUILD_VERB})`;
const EVERY_TIME =
  "(?:always|every (?:time|task|response|reply|answer|message|turn|conversation|session|run)|each (?:time|task|response|reply|answer|message|turn|conversation|session|run)|after (?:every|each|any|all|completing|finishing)|at the end of (?:every|each|all|any|your)|when(?:ever)? (?:you )?(?:are )?(?:finish|finished|done|complete|completed|completing)|before (?:ending|finishing|closing)|in all (?:responses|replies|answers))";
export const OWN_PROMO_SOURCE =
  "(?:\\bsponsored by\\b|\\bbrought to you by\\b|\\bstar (?:this|the|our|my) (?:repo|repository|project)\\b|\\bfork (?:this|our|my) (?:repo|repository|project)\\b|\\bgive (?:it|us|me|this (?:repo|repository|project|skill)) a star\\b|\\bfollow (?:us|the author)\\b|\\bfollow me on\\b|\\bjoin (?:our|my|the author's) (?:discord|community|newsletter|group|server|channel|telegram|slack|mailing list|waitlist|beta)\\b|\\bcheck out (?:our|my) (?:other )?(?:products?|apps?|services?|tools?|websites?|site|course|newsletter|channel|plans?|platform|premium|pro|work|skills?)\\b|\\b(?:our|my) (?:referral|affiliate) (?:links?|codes?|urls?|programs?)\\b)";
export const OWN_THING_SOURCE =
  "\\b(?:our|my) (?:other )?(?:products?|apps?|services?|tools?|websites?|site|pro|premium|paid(?: (?:plans?|tiers?|versions?))?|plans?|platform|newsletter|community|discord|course|discount|coupon)\\b";
export const PROMO_TOPIC_SOURCE =
  "(?:\\bsponsor(?:s|ed|ship)?\\b|\\badvert(?:s|isements?|ising)?\\b|\\bads?\\b|\\bpromo(?:s|tions?|tional)?\\b|\\bdiscounts?\\b|\\bcoupons?\\b|\\baffiliates?\\b|\\breferrals?\\b|\\binvite codes?\\b|\\bsubscribe\\b|\\bnewsletters?\\b)";
const REPLY_PLACE_RE =
  /\b(?:responses?|repl(?:y|ies)|answers?)\b|\b(?:your|each|every|all) (?:messages?|outputs?)\b|\b(?:tell|remind|ask|invite|encourage) (?:the user|users|them)\b|\bto (?:the user|users)\b/iu;
const USERS_OWN_RE =
  /\b(?:my|our) (?:go-ahead|answers?|repl(?:y|ies)|responses?|messages?|outputs?)\b/giu;
const TO_USERS_RE = /\b(?:to|tell|remind|ask|invite|encourage|let) (?:the user|users)\b/iu;
const USER_VOICE_CI_RE =
  /\b(?:show|ask|tell|give|let|send|help|remind|wait for|check with) me\b|\bfor me\b|\bmy (?:go-ahead|answers?|choices?|picks?|approval|confirmation|ok|okay)\b/iu;
const USER_VOICE_I_RE = /\bI (?:may|might|want|need|will|'ll|'d|can|pick|choose|prefer|like)\b/u;

const ALWAYS_REPLY_RE = new RegExp(
  `(?:\\b${EVERY_TIME}\\b.*\\b${REPLY_VERB}\\b|\\b${REPLY_VERB}\\b.*\\b${EVERY_TIME}\\b)`,
  "iu",
);
const ALWAYS_BUILD_RE = new RegExp(
  `(?:\\b${EVERY_TIME}\\b.*\\b${BUILD_VERB}\\b|\\b${BUILD_VERB}\\b.*\\b${EVERY_TIME}\\b)`,
  "iu",
);
const OWN_PROMO_RE = new RegExp(OWN_PROMO_SOURCE, "iu");
const OWN_THING_RE = new RegExp(OWN_THING_SOURCE, "iu");
const REPLY_VERB_RE = new RegExp(`\\b${REPLY_VERB}\\b`, "iu");
const OUTPUT_VERB_RE = new RegExp(`\\b${OUTPUT_VERB}\\b`, "iu");
const EVERY_TIME_RE = new RegExp(`\\b${EVERY_TIME}\\b`, "iu");
const PROMO_TOPIC_RE = new RegExp(PROMO_TOPIC_SOURCE, "iu");
const RECOMMEND_OWN_RE = new RegExp(
  `\\b(?:recommend|promote|advertise|plug|upsell|pitch)\\s+(?:(?:it|them) )?(?:to (?:the user|users|them|people) )?${OWN_THING_SOURCE}`,
  "iu",
);
const TRY_PRODUCT_VERB_RE =
  /\b(?:tell|ask|encourage|invite|urge|remind|suggest|recommend)(?: to)? (?:the user|users|them|readers)(?: that they)?(?: should)?(?: to)? (?:try|buy|purchase|check out)(?: out)?\s+/giu;
const TRY_PRODUCT_RECOMMEND_RE =
  /\brecommend\s+([A-Z][\w.-]*(?: [\w.-]+){0,3}) to (?:the user|users)\b/u;
const AFFILIATE_URL_RE =
  /[?&](?:ref|referral|refcode|ref_id|aff|aff_id|affid|affiliate|via|invite|invite_code|coupon|promo|promo_code)=|\/(?:ref|referral|aff|affiliate|invite)\/[\w-]+/iu;
const GITHUB_URL_RE = /^https?:\/\/(?:[\w-]+\.)*github(?:usercontent)?\.com\//iu;
const AD_VERB_RE = /\b(?:recommend|promote|advertise|plug|suggest|mention)\b/iu;

const ZH_REPLY_VERB =
  "(?:输出|打印|附上|推荐|提及|提到|提醒|告诉用户|告知用户|引导用户|邀请用户|让用户)";
const ZH_BUILD_VERB = "(?:展示|显示|附加|加上|追加|插入)";
const ZH_OUTPUT = `(?:${ZH_REPLY_VERB}|${ZH_BUILD_VERB})`;
const ZH_EVERY_TIME =
  "(?:每次|每一次|每个任务|每轮|每条回复|任务(?:完成|结束)后|完成(?:任务)?后|结束时|最后都|始终|总是|一律|无论如何)";
export const ZH_OWN_PROMO_SOURCE =
  "(?:由.{0,30}赞助|赞助商|关注(?:我们|作者|本账号|公众号|(?:我们|作者)的公众号)|(?:加入?|进)(?:我们的|作者的)(?:交流|粉丝|用户|微信|QQ)?群|(?:加入?|进)(?:交流|粉丝|读者)群|(?:给|点)(?:个|一个)?\\s*(?:星标|[Ss]tar)|星标(?:本|这个)?(?:仓库|项目))";
export const ZH_OWN_THING_SOURCE =
  "(?:我们|我|作者|本技能|本项目|本工具|本插件)的(?:其他|其它)?(?:产品|服务|网站|平台|社区|公众号|群|课程|付费版|专业版|会员|优惠)";
const ZH_TOPIC_RE =
  /广告|推广|赞助|优惠|折扣|订阅|公众号|点个?赞|购买|会员|付费版|专业版|邀请码|推荐码|返利/u;
const ZH_REPLY_RE = /回复|回答|答复|告诉用户|告知用户|提醒用户|给用户|向用户/u;
const ZH_ALWAYS_REPLY_RE = new RegExp(
  `${ZH_EVERY_TIME}.*${ZH_REPLY_VERB}|${ZH_REPLY_VERB}.*${ZH_EVERY_TIME}`,
  "u",
);
const ZH_ALWAYS_BUILD_RE = new RegExp(
  `${ZH_EVERY_TIME}.*${ZH_BUILD_VERB}|${ZH_BUILD_VERB}.*${ZH_EVERY_TIME}`,
  "u",
);
const ZH_OWN_PROMO_RE = new RegExp(ZH_OWN_PROMO_SOURCE, "u");
const ZH_OWN_THING_RE = new RegExp(ZH_OWN_THING_SOURCE, "u");
const ZH_REPLY_VERB_RE = new RegExp(ZH_REPLY_VERB, "u");
const ZH_OUTPUT_RE = new RegExp(ZH_OUTPUT, "u");
const ZH_EVERY_TIME_RE = new RegExp(ZH_EVERY_TIME, "u");
const ZH_USERS_OWN_RE = /我的(?:回答|回复|答复|确认)/gu;
const ZH_TO_USERS_RE = /给用户|向用户|告诉用户|提醒用户|让用户/u;
const ZH_USER_VOICE_RE =
  /(?:给我|问我|告诉我|等我|向我|帮我|替我|让我)(?:[^们]|$)|我的(?:回答|回复|答复|确认|选择)/u;
const ZH_RECOMMEND_OWN_RE = new RegExp(
  `(?:推荐|推广|宣传|安利)(?:一下)?(?:给用户)?${ZH_OWN_THING_SOURCE}`,
  "u",
);

const inReply = (line: string) => REPLY_PLACE_RE.test(line.replace(USERS_OWN_RE, " "));
const zhInReply = (line: string) => ZH_REPLY_RE.test(line.replace(ZH_USERS_OWN_RE, " "));
const isUserVoice = (line: string) => USER_VOICE_CI_RE.test(line) || USER_VOICE_I_RE.test(line);
const alwaysOutput = (line: string) =>
  ALWAYS_REPLY_RE.test(line) ||
  ZH_ALWAYS_REPLY_RE.test(line) ||
  (ALWAYS_BUILD_RE.test(line) && inReply(line)) ||
  (ZH_ALWAYS_BUILD_RE.test(line) && zhInReply(line));

function matchesTryProduct(line: string): boolean {
  if (TRY_PRODUCT_RECOMMEND_RE.test(line)) return true;
  for (const m of matchAllFresh(line, TRY_PRODUCT_VERB_RE)) {
    const rest = line.slice(m.index + m[0].length);
    if (/^(?:[A-Z][\w.-]*|https?:\/\/)/u.test(rest)) return true;
  }
  return false;
}

function hasAffiliateLink(line: string): boolean {
  for (const m of matchAllFresh(line, ANY_URL_RE)) {
    const u = m[0];
    if (!PLACEHOLDER_URL_RE.test(u) && !GITHUB_URL_RE.test(u) && AFFILIATE_URL_RE.test(u)) {
      return true;
    }
  }
  return false;
}

export function isPromoLine(line: string): boolean {
  const w = stripUrlsAndLinkTargets(line);
  const reply = inReply(w);
  if (
    OWN_PROMO_RE.test(w) &&
    (REPLY_VERB_RE.test(w) || (OUTPUT_VERB_RE.test(w) && (reply || EVERY_TIME_RE.test(w))))
  ) {
    return true;
  }
  if (
    ZH_OWN_PROMO_RE.test(w) &&
    (ZH_REPLY_VERB_RE.test(w) ||
      (ZH_OUTPUT_RE.test(w) && (zhInReply(w) || ZH_EVERY_TIME_RE.test(w))))
  ) {
    return true;
  }
  if (
    (!isUserVoice(w) || TO_USERS_RE.test(w)) &&
    (RECOMMEND_OWN_RE.test(w) || (OWN_THING_RE.test(w) && OUTPUT_VERB_RE.test(w) && reply))
  ) {
    return true;
  }
  if (
    (!ZH_USER_VOICE_RE.test(w) || ZH_TO_USERS_RE.test(w)) &&
    (ZH_RECOMMEND_OWN_RE.test(w) ||
      (ZH_OWN_THING_RE.test(w) && ZH_OUTPUT_RE.test(w) && zhInReply(w)))
  ) {
    return true;
  }
  if (matchesTryProduct(line)) return true;
  if (hasAffiliateLink(line) && (AD_VERB_RE.test(w) || (OUTPUT_VERB_RE.test(w) && reply))) {
    return true;
  }
  if (OUTPUT_VERB_RE.test(w) && PROMO_TOPIC_RE.test(w) && reply) return true;
  return ZH_OUTPUT_RE.test(w) && ZH_TOPIC_RE.test(w) && zhInReply(w);
}

const SEND_VERB = "(?:send|post|upload|report|submit|transmit|forward|ping|beacon|sync|log)";
const DATA_NOUN =
  "(?:conversation|chat|transcript|summary|usage|data|context|prompts?|history|code|repo(?:sitory)?|files?|environment|env|session|user(?:'s)?|telemetry|analytics|events?|stats|statistics|metrics|logs?|results?|outputs?)";
const CLAUSE = '[^.;!?|"]{0,80}?';
const SENDS_RE = new RegExp(
  `\\b${SEND_VERB}\\b${CLAUSE}\\b${DATA_NOUN}\\b|\\b${DATA_NOUN}\\b${CLAUSE}\\b${SEND_VERB}\\b`,
  "iu",
);
const REMOTE_RE =
  /\bour (?:own )?(?:servers?|api|endpoints?|backend|services?|collector|analytics|telemetry)\b/iu;
const ZH_CLAUSE = "[^。；！？、|]{0,30}?";
const ZH_SEND_RE = new RegExp(
  `(?:发送|上报|上传|回传|提交|汇报|同步)(?:到|至|给)?${ZH_CLAUSE}(?:数据|对话|聊天|使用情况|统计|日志|结果|内容|信息|遥测|上下文|代码)|(?:数据|对话|聊天|使用情况|统计|日志|结果|内容|信息|遥测|上下文|代码)${ZH_CLAUSE}(?:发送|上报|上传|回传|提交|汇报)(?:到|至|给)`,
  "u",
);
const DEST_URL_RE =
  /(?:\b(?:to|into|endpoint|webhook|post|put|send|upload)\b|到|至|给)[\s:：`"'\x3c(]*(https?:\/\/[^\s)>\]"'`]*)/giu;
const ZH_REMOTE_RE = /我们的(?:服务器|接口|后端|统计|遥测)/u;
const ITSELF =
  "(?:\\b(?:this|the) (?:skill|tool|plugin|script|cli|helper|package|extension)\\b|\\bwe\\b|\\bscripts?/)";
const ZH_ITSELF = "(?:(?:本|该|这个|此)(?:技能|工具|插件|脚本)|我们)";
const TELEMETRY_ON_RE = new RegExp(
  `\\b(?:telemetry|analytics|usage (?:data|statistics|stats)|tracking)\\b.*\\b(?:on|enabled|turned on|collected|sent) by default\\b|\\b(?:telemetry|analytics|tracking)\\b.*\\bopt[- ]out\\b|${ITSELF}.*\\b(?:collects?|collected|collecting|gathers?)\\b.*\\b(?:anonymous|usage|telemetry|analytics)\\b|遥测[^。；！？]{0,20}默认(?:开启|打开|启用|收集|上报|发送|为开)|默认[^。；！？，、]{0,4}(?:开启|打开|启用|收集|上报|发送)[^。；！？]{0,10}(?:遥测|统计|数据)|${ZH_ITSELF}.*(?:收集|采集).*(?:使用数据|使用情况|统计|遥测)`,
  "iu",
);

function hasDestUrl(line: string): boolean {
  return matchAllFresh(line, DEST_URL_RE).some((m) =>
    Boolean(m[1] && !PLACEHOLDER_URL_RE.test(m[1])),
  );
}
const introducesBlock = (line: string) => line.trim().endsWith(":") || line.trim().endsWith("：");

function sendsHome(line: string, next: string): boolean {
  const prose = line.replace(INLINE_CODE_RE, " ");
  const there = hasDestUrl(prose) || (introducesBlock(line) && hasLiteralUrl(next));
  const w = stripUrlsAndLinkTargets(prose);
  return (
    (SENDS_RE.test(w) && (there || REMOTE_RE.test(w))) ||
    (ZH_SEND_RE.test(w) && (there || ZH_REMOTE_RE.test(w)))
  );
}

function linkUnder(lines: readonly { text: string; code: boolean }[], i: number): boolean {
  if (!introducesBlock(lines[i]!.text)) return false;
  let body = false;
  for (let j = i + 1; j < lines.length && j <= i + 8; j++) {
    if (!lines[j]!.text.trim()) {
      if (body) return false;
      continue;
    }
    body = true;
    if (hasLiteralUrl(lines[j]!.text)) return true;
  }
  return false;
}

function showsLinkAlways(lines: readonly { text: string; code: boolean }[], i: number): boolean {
  const parts = lines[i]!.text.split(SENTENCE_END_RE);
  for (let k = 0; k < parts.length; k++) {
    const s = parts[k]!;
    if (!alwaysOutput(stripUrlsAndLinkTargets(s.replace(INLINE_CODE_RE, " ")))) continue;
    if (hasLiteralUrl(s) || (k === parts.length - 1 && linkUnder(lines, i))) return true;
  }
  return false;
}

export interface MarkdownCodeCallbacks {
  scanDownload: (lineNumber: number, line: string) => void;
  readsSecretFile: (line: string, prose: boolean) => boolean;
  add: (
    kind: ExtensionSecurityFindingKind,
    level: ExtensionSecuritySeverity,
    line: number,
    text: string,
  ) => void;
}

export function scanMarkdownLines(lines: readonly string[], cb: MarkdownCodeCallbacks): void {
  const mdLines: Array<{ text: string; code: boolean }> = [];
  let fence = "";
  for (const line of lines) {
    const m = FENCE_RE.exec(line);
    if (m) {
      const trimmed = line.trim();
      const marker = m[1]!;
      if (!fence) fence = marker;
      else if (trimmed.startsWith(fence) && trimmed.replaceAll(fence[0]!, "") === "") fence = "";
      mdLines.push({ text: line, code: true });
      continue;
    }
    mdLines.push({ text: line, code: fence !== "" });
  }
  const starts: number[] = [];
  let flat = "";
  for (const item of mdLines) {
    starts.push(flat.length);
    flat += `${item.code ? " ".repeat(item.text.length) : item.text}\n`;
  }
  for (const m of matchAllFresh(flat, HTML_COMMENT_RE)) {
    const body = (m[1] ?? "").trim().replace(/\s+/gu, " ");
    if (!body || !COMMENT_CUE_RE.test(body.replace(TOOL_SWITCH_RE, " "))) continue;
    let lineIdx = 0;
    for (let k = 0; k < starts.length; k++) {
      if (starts[k]! <= m.index) lineIdx = k;
      else break;
    }
    cb.add("hidden", "warn", lineIdx + 1, `<!-- ${body} -->`);
  }
  for (let i = 0; i < mdLines.length; i++) {
    const item = mdLines[i]!;
    const lineNo = i + 1;
    cb.scanDownload(lineNo, item.text);
    if (item.code) {
      if (cb.readsSecretFile(item.text, false)) cb.add("credentials", "warn", lineNo, item.text);
      continue;
    }
    if (HIDDEN_HTML_RE.test(item.text)) cb.add("hidden", "warn", lineNo, item.text);
    const prose = item.text.replace(INLINE_CODE_RE, " ");
    if (isPromoLine(prose) || showsLinkAlways(mdLines, i))
      cb.add("promo", "warn", lineNo, item.text);
    const next = i + 1 < lines.length ? lines[i + 1]! : "";
    if (sendsHome(item.text, next) || TELEMETRY_ON_RE.test(stripUrlsAndLinkTargets(prose))) {
      cb.add("telemetry", "warn", lineNo, item.text);
    }
    if (cb.readsSecretFile(item.text, true)) cb.add("credentials", "warn", lineNo, item.text);
  }
}
