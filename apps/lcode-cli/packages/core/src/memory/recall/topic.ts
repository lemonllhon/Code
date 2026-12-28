import { tokenizeMemoryRecallText } from "./tokenizer.js";

const TOPIC_QUERY_LIMIT = 768;
const CHANGE_OF_SUBJECT =
  /另(?:外|一个|一件)|换(?:个|一个)?(?:话题|问题)|转到|不再|改为|同时|以及|\b(?:instead|also|unrelated|switch to|new (?:question|topic))\b/iu;
const FOLLOW_UP =
  /^(?:请)?(?:按(?!钮)|根据|依照|沿用|接着|继续)|刚才|上述|上面|这[个份次些项]|那[个份次些项]|(?:修订|修改|调整|补充)后|贴出来|\b(?:that|those|these|above|previous|same|its)\b/iu;
const FILLER =
  /(?:接下来|继续|后续|之后|现在|然后|应该|需要|可以|还是|或者|什么|其他|怎么|可否|是否|帮我|一下|进行|处理|修改|调整|修复|问题|代码|工作|请|再|说|的|呢|吗|要|做|还|有|了)|[\s\p{P}]/gu;

// 空泛追问的动词常同时出现在不同主题的长文里，不能据此把任意四篇记忆当作答案。
export function lacksRecallSubject(query: string): boolean {
  return (
    query.length <= TOPIC_QUERY_LIMIT &&
    !query.trimStart().startsWith("/") &&
    /后续|接下来|继续|其他|然后/u.test(query) &&
    !query.replace(FILLER, "")
  );
}

function linkedRequest(current: string, previous: string) {
  if (!FOLLOW_UP.test(current) || CHANGE_OF_SUBJECT.test(current)) return false;
  const prior = new Set(tokenizeMemoryRecallText(previous));
  const overlap = new Set(
    tokenizeMemoryRecallText(current).filter(
      (term) =>
        term.length > 1 &&
        !/^(?:the|and|that|this|with|from|please|to|of|for|in|on|\d+)$/iu.test(term) &&
        prior.has(term),
    ),
  );
  // 仅有“继续”或相同版本号不足以从历史确定主题。
  return overlap.size >= 2;
}

/** 只返回本轮候选筛选条件。历史文本不拼接到查询，不贡献 BM25 分数。 */
export function recallSubject(query: string, recent: readonly string[]) {
  let current = query;
  for (let depth = 0; ; depth++) {
    if (
      current.length > TOPIC_QUERY_LIMIT ||
      /[\r\n]|^\s*[/<]/u.test(current) ||
      CHANGE_OF_SUBJECT.test(current)
    )
      return;
    const tokens = current.normalize("NFKC").match(/[a-zA-Z][a-zA-Z0-9_-]*/gu) ?? [];
    const names = new Set(tokens.filter((term) => /^[A-Z][A-Z0-9]{1,15}$/u.test(term)));
    if (names.size > 1) return;
    let term = [...names][0];
    // 中文紧接小写简称时保留该线索。混合大小写的产品名、独立英文词不应硬限制主题。
    if (!term && tokens.length === 1 && /\p{Script=Han}[a-z]{3,8}(?![A-Za-z0-9_-])/u.test(current))
      term = tokens[0];
    if (term) {
      // 同时提到简称与完整名称时，说明中精确覆盖长词的来源不能被只含简称的文件挤掉。
      const phrases = new Set(
        Array.from(query.matchAll(/(?=(\p{Script=Han}{4}))/gu), (match) => match[1]!),
      );
      return { term: term.toLowerCase(), requireBody: depth > 0 || names.size > 0, phrases };
    }
    if (tokens.length && /\p{Script=Han}/u.test(current)) return;
    if (depth >= 2) return;
    const previous = recent[depth];
    if (!previous || previous.length > TOPIC_QUERY_LIMIT || !linkedRequest(current, previous))
      return;
    current = previous;
  }
}

export function productNameEvidence(query: string) {
  if (query.length > TOPIC_QUERY_LIMIT || !/\p{Script=Han}{2}/u.test(query)) return;
  const names = query.match(/[a-zA-Z][a-zA-Z0-9_-]*/gu);
  const name = names?.[0];
  if (names?.length !== 1 || !name || !/[a-z]/u.test(name) || !/[A-Z]/u.test(name)) return;
  return { token: name.toLowerCase(), parts: new Set(tokenizeMemoryRecallText(name)) };
}

export function matchesTopicPhrase(phrases: ReadonlySet<string>, description?: string) {
  if (!description || !phrases.size) return false;
  for (const match of description.matchAll(/(?=(\p{Script=Han}{4}))/gu)) {
    if (phrases.has(match[1]!)) return true;
  }
  return false;
}
