// CLI AskUserQuestion 落库时将 output 格式化为固定英文包装文本（见 ask-user-question.ts），
// 且题面与答案中的双引号未做转义。这里仅识别三种精确包装句并以已知题面作锚点解析，
// 避免误解析旧版无包装的 Claude ACP 裸文本（例如 "Choose"="One"）。

const EMPTY_ANSWERS_TEXT =
  "The user did not provide answers to these questions. Continue using your best judgment; do not treat this as a rejection or invent a user preference.";

const ALL_ANSWERED_PREFIX = "User has answered your questions: ";
const ALL_ANSWERED_SUFFIX = ". You can now continue with the user's answers in mind.";

const PARTIAL_ANSWERED_PREFIX_PATTERN =
  /^The user answered some questions and skipped \d+\. Provided answers: /;
const PARTIAL_ANSWERED_SUFFIX =
  ". Continue with the provided answers and use your best judgment for the unanswered questions; do not invent user preferences.";

const SELECTED_PREVIEW_MARKER = '" selected preview:\n';
const USER_NOTES_MARKER = '" user notes: ';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractAnswersBody(text: string): string | undefined {
  if (text.startsWith(ALL_ANSWERED_PREFIX) && text.endsWith(ALL_ANSWERED_SUFFIX)) {
    return text.slice(ALL_ANSWERED_PREFIX.length, text.length - ALL_ANSWERED_SUFFIX.length);
  }
  const partialPrefixMatch = PARTIAL_ANSWERED_PREFIX_PATTERN.exec(text);
  if (partialPrefixMatch && text.endsWith(PARTIAL_ANSWERED_SUFFIX)) {
    return text.slice(partialPrefixMatch[0].length, text.length - PARTIAL_ANSWERED_SUFFIX.length);
  }
  return undefined;
}

function stripAnswerAnnotations(rawSegment: string): string | undefined {
  const previewIndex = rawSegment.indexOf(SELECTED_PREVIEW_MARKER);
  if (previewIndex !== -1) {
    return rawSegment.slice(0, previewIndex);
  }
  const notesIndex = rawSegment.indexOf(USER_NOTES_MARKER);
  if (notesIndex !== -1) {
    return rawSegment.slice(0, notesIndex);
  }
  if (rawSegment.endsWith('"')) {
    return rawSegment.slice(0, -1);
  }
  return undefined;
}

function parseAnswersBody(
  body: string,
  cursor: number,
  remainingQuestions: readonly string[],
): Record<string, string> | undefined {
  if (cursor === body.length) {
    return {};
  }

  for (let i = 0; i < remainingQuestions.length; i += 1) {
    const question = remainingQuestions[i];
    if (!question) {
      continue;
    }
    const anchor = `"${question}"="`;
    if (!body.startsWith(anchor, cursor)) {
      continue;
    }

    const valueStart = cursor + anchor.length;
    const nextRemaining = [...remainingQuestions.slice(0, i), ...remainingQuestions.slice(i + 1)];

    // 先尝试继续匹配后续题面分隔符，避免答案正文内含 `, "其他题面"=` 时提前截断。
    for (const nextQuestion of nextRemaining) {
      const separator = `, "${nextQuestion}"="`;
      let separatorIndex = body.indexOf(separator, valueStart);
      while (separatorIndex !== -1) {
        const answer = stripAnswerAnnotations(body.slice(valueStart, separatorIndex));
        if (answer !== undefined) {
          const rest = parseAnswersBody(body, separatorIndex + 2, nextRemaining);
          if (rest !== undefined) {
            return { [question]: answer, ...rest };
          }
        }
        separatorIndex = body.indexOf(separator, separatorIndex + 1);
      }
    }

    const tailAnswer = stripAnswerAnnotations(body.slice(valueStart));
    if (tailAnswer !== undefined) {
      return { [question]: tailAnswer };
    }
  }

  return undefined;
}

function collectCandidateStrings(output: unknown, out: string[], depth = 0): void {
  if (depth > 4) {
    return;
  }
  if (typeof output === "string") {
    const trimmed = output.trim();
    if (trimmed.length > 0) {
      out.push(trimmed);
    }
    return;
  }
  if (Array.isArray(output)) {
    for (const item of output) {
      collectCandidateStrings(item, out, depth + 1);
    }
    return;
  }
  if (!isPlainRecord(output)) {
    return;
  }
  if (typeof output.text === "string") {
    collectCandidateStrings(output.text, out, depth + 1);
  }
  if (output.content !== undefined) {
    collectCandidateStrings(output.content, out, depth + 1);
  }
}

export function parseFormattedAskUserQuestionOutput(
  output: unknown,
  questionTexts: readonly string[],
): Record<string, string> | undefined {
  const candidates: string[] = [];
  collectCandidateStrings(output, candidates);
  if (candidates.length === 0) {
    return undefined;
  }

  // 按题面长度降序排列，防止短题面是长题面前缀时抢先误匹配。
  const sortedQuestions = [...new Set(questionTexts.filter((item) => item.length > 0))].sort(
    (left, right) => right.length - left.length,
  );

  for (const candidate of candidates) {
    if (candidate === EMPTY_ANSWERS_TEXT) {
      return {};
    }
    if (sortedQuestions.length === 0) {
      continue;
    }
    const body = extractAnswersBody(candidate);
    if (body === undefined) {
      continue;
    }
    const parsed = parseAnswersBody(body, 0, sortedQuestions);
    if (parsed !== undefined && Object.keys(parsed).length > 0) {
      return parsed;
    }
  }

  return undefined;
}
