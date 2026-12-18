// 零依赖、无分配高精度 Prompt Token 估算器（源自实测 BPE 字符比与连续字符折叠上限）。
// 消除传统 chars/3 对缩进 JSON、表格、连续空白/分隔符 3-21x 的误高估，避免误触发提前压缩。

const RUN_CAP_LETTER = 8;
const RUN_CAP_SPACE = 128;
const RUN_CAP_NEWLINE = 16;
const RUN_CAP_TAB = 8;
const RUN_CAP_PUNCT = 64;

const EMOJI_TOKENS = 2;

interface TokenCalibration {
  readonly asciiBytesPerToken: number;
  readonly cjkTokensPerChar: number;
  readonly digitCharsPerToken: number;
  readonly latinExtTokensPerChar: number;
  readonly otherUnicodeTokensPerChar: number;
  readonly letterRunCap?: number;
}

// 均衡估算：面向自动压缩与上下文预算，对空白/缩进/标点分隔符执行折叠，同时贴合真实代码与 CJK 密度。
const BALANCED_CALIBRATION: TokenCalibration = {
  asciiBytesPerToken: 3.5,
  cjkTokensPerChar: 0.65,
  digitCharsPerToken: 3,
  latinExtTokensPerChar: 0.35,
  otherUnicodeTokensPerChar: 0.5,
};

// 保守下界估算：用于通用 400 后验超窗重分类，宁可低估也避免把小请求误判为上下文超限。
const CONSERVATIVE_CALIBRATION: TokenCalibration = {
  asciiBytesPerToken: 6,
  cjkTokensPerChar: 0.4,
  digitCharsPerToken: 3.5,
  latinExtTokensPerChar: 0.25,
  otherUnicodeTokensPerChar: 1 / 3,
  letterRunCap: RUN_CAP_LETTER,
};

function isCjkCodeUnit(ch: number): boolean {
  return (
    (ch >= 0x4e00 && ch <= 0x9fff) ||
    (ch >= 0x3400 && ch <= 0x4dbf) ||
    (ch >= 0xf900 && ch <= 0xfaff) ||
    (ch >= 0x3040 && ch <= 0x30ff) ||
    (ch >= 0xac00 && ch <= 0xd7af)
  );
}

function cappedRun(run: number, tokensPerChar: number, cap: number): number {
  return Math.min(run * tokensPerChar, Math.ceil(run / cap));
}

function estimateWithCalibration(text: string, cal: TokenCalibration): number {
  if (!text) return 0;
  let total = 0;
  let digits = 0;
  const len = text.length;
  for (let i = 0; i < len; ) {
    const ch = text.charCodeAt(i);
    if (ch >= 0xd800 && ch <= 0xdbff && i + 1 < len) {
      const cp = text.codePointAt(i) ?? 0;
      if (cp >= 0x1f3fb && cp <= 0x1f3ff) {
        // 肤色修饰符与前序 emoji 合并计费，不单独增加 token。
        i += 2;
        continue;
      }
      total += EMOJI_TOKENS;
      i += 2;
      continue;
    }
    let j = i + 1;
    while (j < len && text.charCodeAt(j) === ch) j++;
    const run = j - i;
    if (ch >= 0x30 && ch <= 0x39) {
      digits += run;
    } else if (ch === 0x20) {
      total += cappedRun(run, 1 / cal.asciiBytesPerToken, RUN_CAP_SPACE);
    } else if (ch === 0x0a || ch === 0x0d) {
      total += cappedRun(run, 1 / 3, RUN_CAP_NEWLINE);
    } else if (ch === 0x09) {
      total += cappedRun(run, 1 / 3, RUN_CAP_TAB);
    } else if (ch >= 0x21 && ch <= 0x7e) {
      const isLetter = (ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a);
      if (isLetter && cal.letterRunCap === undefined) {
        total += run / cal.asciiBytesPerToken;
      } else {
        total += cappedRun(
          run,
          1 / cal.asciiBytesPerToken,
          isLetter ? cal.letterRunCap! : RUN_CAP_PUNCT,
        );
      }
    } else if (isCjkCodeUnit(ch)) {
      total += run * cal.cjkTokensPerChar;
    } else {
      total += run * (ch <= 0xff ? cal.latinExtTokensPerChar : cal.otherUnicodeTokensPerChar);
    }
    i = j;
  }
  if (digits > 0) total += digits / cal.digitCharsPerToken;
  return Math.ceil(total);
}

/** 均衡精度零依赖 Prompt Token 估算（支持 CJK、数字、Emoji 及连续空白/重复字符折叠）。 */
export function estimatePromptTokens(text: string): number {
  return estimateWithCalibration(text, BALANCED_CALIBRATION);
}

/** 保守下界 Token 估算，仅用于厂商通用 HTTP 400 的后验超窗重分类。 */
export function estimatePromptTokensConservative(text: string): number {
  return estimateWithCalibration(text, CONSERVATIVE_CALIBRATION);
}
