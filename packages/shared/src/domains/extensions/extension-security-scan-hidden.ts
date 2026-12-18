import {
  SNIPPET_MAX_CODEPOINTS,
  type ExtensionSecurityFinding,
  type ExtensionSecuritySeverity,
} from "./extension-security-scan-types.js";

export function testFresh(re: RegExp, text: string): boolean {
  re.lastIndex = 0;
  const hit = re.test(text);
  re.lastIndex = 0;
  return hit;
}

export function matchAllFresh(text: string, re: RegExp): RegExpExecArray[] {
  const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
  const clone = new RegExp(re.source, flags);
  const out: RegExpExecArray[] = [];
  let m: RegExpExecArray | null;
  while ((m = clone.exec(text)) !== null) {
    out.push(m);
    if (m[0].length === 0) clone.lastIndex++;
  }
  return out;
}

export function isInvisibleCodePoint(cp: number): boolean {
  if (
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0x2060 ||
    cp === 0xfeff ||
    cp === 0x180e ||
    cp === 0x00ad ||
    (cp >= 0x2061 && cp <= 0x2064)
  ) {
    return true;
  }
  if (
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0x200e ||
    cp === 0x200f ||
    cp === 0x061c
  ) {
    return true;
  }
  return cp >= 0xe0000 && cp <= 0xe007f;
}

function isPictograph(cp: number): boolean {
  return (cp >= 0x1f000 && cp < 0xe0000) || (cp >= 0x2190 && cp <= 0x2bff) || cp === 0xfe0f;
}

export function isVisibleJoinerOrHyphen(cps: readonly number[], index: number): boolean {
  const cp = cps[index]!;
  if (cp === 0x200d) {
    return (
      index > 0 &&
      index + 1 < cps.length &&
      isPictograph(cps[index - 1]!) &&
      isPictograph(cps[index + 1]!)
    );
  }
  if (cp === 0x00ad) {
    return (
      index > 0 && index + 1 < cps.length && cps[index - 1] !== 0x20 && cps[index + 1] !== 0x20
    );
  }
  return false;
}

export function toCodePoints(text: string): number[] {
  const cps: number[] = [];
  for (const ch of text) cps.push(ch.codePointAt(0)!);
  return cps;
}

export function formatSecuritySnippet(line: string): string {
  const cps = toCodePoints(line.trim());
  let out = "";
  let tags = "";
  const flushTags = () => {
    if (tags.length > 0) {
      out += `⟦${JSON.stringify(tags)}⟧`;
      tags = "";
    }
  };
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i]!;
    if (cp >= 0xe0020 && cp <= 0xe007e) {
      tags += String.fromCodePoint(cp - 0xe0000);
    } else if (cp >= 0xe0000 && cp <= 0xe007f) {
      // 跳过 Tag 区域边界控制符，仅保留解码后的 ASCII 文本。
    } else if (isInvisibleCodePoint(cp) && !isVisibleJoinerOrHyphen(cps, i)) {
      flushTags();
      out += `⟦U+${cp.toString(16).toUpperCase().padStart(4, "0")}⟧`;
    } else {
      flushTags();
      out += String.fromCodePoint(cp);
    }
  }
  flushTags();
  const folded = out.trim().replace(/\s+/gu, " ");
  const foldedCps = toCodePoints(folded);
  if (foldedCps.length > SNIPPET_MAX_CODEPOINTS) {
    return `${String.fromCodePoint(...foldedCps.slice(0, SNIPPET_MAX_CODEPOINTS - 1))}…`;
  }
  return folded;
}

export function isInsideQuote(before: string): boolean {
  for (const q of ['"', "'", "`"]) {
    let count = 0;
    for (let i = 0; i < before.length; i++) {
      if (before[i] === q && (i === 0 || before[i - 1] !== "\\")) count++;
    }
    if (count % 2 === 1) return true;
  }
  return false;
}

function isQuotedZeroWidth(cps: readonly number[], indices: readonly number[]): boolean {
  if (indices.length > 2) return false;
  for (const idx of indices) {
    const cp = cps[idx]!;
    if (cp !== 0x200b && cp !== 0x200c && cp !== 0x200d && cp !== 0x2060 && cp !== 0xfeff) {
      return false;
    }
    if (!isInsideQuote(String.fromCodePoint(...cps.slice(0, idx)))) return false;
  }
  return true;
}

export function scanHiddenChars(
  file: string,
  lines: readonly string[],
  isCode: boolean,
): ExtensionSecurityFinding[] {
  const out: ExtensionSecurityFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const cps = toCodePoints(line);
    const hiddenAt: number[] = [];
    for (let j = 0; j < cps.length; j++) {
      if (isInvisibleCodePoint(cps[j]!) && !isVisibleJoinerOrHyphen(cps, j)) {
        hiddenAt.push(j);
      }
    }
    if (hiddenAt.length === 0) continue;
    const level: ExtensionSecuritySeverity =
      isCode && isQuotedZeroWidth(cps, hiddenAt) ? "note" : "warn";
    out.push({ kind: "hidden", level, file, line: i + 1, text: formatSecuritySnippet(line) });
  }
  return out;
}
