import { createHash } from "node:crypto";
import { Jimp, JimpMime } from "jimp";
import { findPrivacyMatches } from "@lcode/shared/privacy-rules";
import type { EffectiveProviderExecutionPolicy } from "@lcode/shared/provider-execution-policy";
import {
  drawRedactionLabel,
  paintRedactionBlackBox,
  widenBoxForLabel,
  type PixelRect,
} from "./privacy-image-font.js";
import {
  AsyncSemaphore,
  BoundedLruCache,
  parseImageDataUrl,
  validateImageBytes,
} from "./privacy-image-guard.js";
import {
  getPrivacyImageOcrEngine,
  onPrivacyOcrEngineChanged,
  type OcrLine,
  type OcrWord,
  type PrivacyImageOcrEngine,
} from "./privacy-ocr-os.js";

type PrivacyPolicy = EffectiveProviderExecutionPolicy["privacy"];

// 西里尔与希腊字母到拉丁字母的形似映射（成对排列，避免冗长字典展开）。
const HOMOGLYPH_PAIRS =
  "аaсcԁdеeһhіiјjӏlоoрpԛqѕsуyԝwхxАAВBСCЕEНHІIЈJКKМMОOРPЅSТTХXУYԚQԜWοoρpνvιiαaκkχxυuΑAΒBΕEΖZΗHΙIΚKΜMΝNΟOΡPΤTΥYΧX";
const HOMOGLYPH_TO_LATIN: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  const chars = Array.from(HOMOGLYPH_PAIRS);
  for (let i = 0; i + 1 < chars.length; i += 2) map.set(chars[i]!, chars[i + 1]!);
  return map;
})();

/**
 * 归一化 OCR 常见字符偏差：长破折号→ASCII `-`，全角 ASCII→半角，
 * 并在含 ASCII 字母/数字的词内将西里尔/希腊形似字母转为拉丁字符（纯俄语/希腊语词不受影响）。
 */
export function normalizeOcrWordAsTyped(word: string): string {
  const hasLatinOrDigit = /[A-Za-z0-9]/u.test(word);
  let out = "";
  for (const ch of word) {
    const code = ch.codePointAt(0)!;
    if ((code >= 0x2010 && code <= 0x2015) || code === 0x2212 || code === 0xfe58 || code === 0xfe63) {
      out += "-";
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCodePoint(code - 0xff01 + 0x21);
    } else if (hasLatinOrDigit && HOMOGLYPH_TO_LATIN.has(ch)) {
      out += HOMOGLYPH_TO_LATIN.get(ch)!;
    } else {
      out += ch;
    }
  }
  return out;
}

interface WordSpan {
  start: number;
  end: number;
  line: number;
  word: number;
}

export function flattenOcrLines(lines: OcrLine[]): { text: string; spans: WordSpan[] } {
  let text = "";
  const spans: WordSpan[] = [];
  for (let li = 0; li < lines.length; li++) {
    if (li > 0) text += "\n";
    const line = lines[li]!;
    for (let wi = 0; wi < line.length; wi++) {
      const word = line[wi]!;
      if (wi > 0 && word.space) text += " ";
      const start = text.length;
      text += normalizeOcrWordAsTyped(word.text);
      spans.push({ start, end: text.length, line: li, word: wi });
    }
  }
  return { text, spans };
}

function guessCharacterEdges(typed: string, box: PixelRect): number[] {
  const chars = [...typed];
  const weights: number[] = [];
  let total = 0;
  for (const ch of chars) {
    const code = ch.codePointAt(0)!;
    let w = 1.0;
    if ("ijlI.,:;'|!`".includes(ch)) w = 0.5;
    else if ('frt()[]{}-/\\"'.includes(ch)) w = 0.7;
    else if ("mwMW@".includes(ch)) w = 1.5;
    else if (code >= 0x41 && code <= 0x5a) w = 1.2;
    else if (code >= 0x1100) w = 2.0;
    weights.push(w);
    total += w;
  }
  const edges = [box.x0];
  let sum = 0;
  const boxW = box.x1 - box.x0;
  for (const w of weights) {
    sum += w;
    edges.push(box.x0 + Math.round((boxW * sum) / total));
  }
  return edges;
}

function edgesValid(edges: number[] | undefined, charCount: number, box: PixelRect): edges is number[] {
  if (!edges || edges.length !== charCount + 1) return false;
  if (edges[0]! < box.x0 - 1 || edges[charCount]! > box.x1 + 1) return false;
  for (let i = 1; i <= charCount; i++) {
    if (edges[i]! <= edges[i - 1]!) return false;
  }
  return true;
}

function sliceWordBox(word: OcrWord, typed: string, startOffset: number, endOffset: number): PixelRect {
  const chars = [...typed];
  const n = chars.length;
  if ((startOffset <= 0 && endOffset >= typed.length) || n === 0) return { ...word.box };
  const i = Array.from(typed.slice(0, startOffset)).length;
  const j = i + Array.from(typed.slice(startOffset, endOffset)).length;
  const valid = edgesValid(word.edges, n, word.box);
  const edges = valid ? word.edges! : guessCharacterEdges(typed, word.box);
  let x0 = edges[i]!;
  let x1 = edges[j]!;
  if (!valid) {
    const boxW = word.box.x1 - word.box.x0;
    const mono = (k: number) => word.box.x0 + Math.floor((boxW * k + n / 2) / n);
    x0 = Math.min(x0, mono(i));
    x1 = Math.max(x1, mono(j));
    // 估算切分边界时向切口多扩 1 字符宽度，避免误差漏出首尾敏感字符。
    const guard = Math.ceil(boxW / n);
    if (i > 0) x0 -= guard;
    if (j < n) x1 += guard;
  }
  return {
    x0: Math.max(word.box.x0, x0),
    y0: word.box.y0,
    x1: Math.min(word.box.x1, x1),
    y1: word.box.y1,
  };
}

export function computeWideningRoom(lines: OcrLine[], box: PixelRect): { lo: number; hi: number } {
  let lo = -1_000_000;
  let hi = 1_000_000;
  const boxMidY = (box.y0 + box.y1) / 2;
  for (const line of lines) {
    for (const word of line) {
      const b = word.box;
      const wordMidY = (b.y0 + b.y1) / 2;
      const overlapsY =
        (wordMidY >= box.y0 && wordMidY < box.y1) || (boxMidY >= b.y0 && boxMidY < b.y1);
      if (!overlapsY) continue;
      if (b.x1 <= box.x0) lo = Math.max(lo, b.x1);
      else if (b.x0 >= box.x1) hi = Math.min(hi, b.x0);
      else {
        if (b.x0 < box.x0) lo = Math.max(lo, box.x0);
        if (b.x1 > box.x1) hi = Math.min(hi, box.x1);
      }
    }
  }
  return { lo, hi };
}

export interface RedactionPatch {
  box: PixelRect;
  label: string;
  lo: number;
  hi: number;
}

export function computeRedactionPatches(
  lines: OcrLine[],
  policy: PrivacyPolicy,
  issueToken: (value: string, kind: string) => string,
): RedactionPatch[] {
  const { text, spans } = flattenOcrLines(lines);
  if (!text) return [];
  const matches = findPrivacyMatches(text, policy);
  const patches: RedactionPatch[] = [];
  let coveredEnd = 0;
  for (const match of matches) {
    if (match.start < coveredEnd) continue;
    coveredEnd = match.end;
    const lineBoxes: RedactionPatch[] = [];
    let currentLine = -1;
    for (const span of spans) {
      if (span.start >= match.end || span.end <= match.start) continue;
      const word = lines[span.line]![span.word]!;
      const part = sliceWordBox(
        word,
        text.slice(span.start, span.end),
        Math.max(match.start, span.start) - span.start,
        Math.min(match.end, span.end) - span.start,
      );
      if (part.x1 <= part.x0 || part.y1 <= part.y0) continue;
      if (span.line === currentLine && lineBoxes.length > 0) {
        const last = lineBoxes[lineBoxes.length - 1]!.box;
        last.x0 = Math.min(last.x0, part.x0);
        last.y0 = Math.min(last.y0, part.y0);
        last.x1 = Math.max(last.x1, part.x1);
        last.y1 = Math.max(last.y1, part.y1);
      } else {
        currentLine = span.line;
        lineBoxes.push({ box: part, label: "", lo: -1_000_000, hi: 1_000_000 });
      }
    }
    if (lineBoxes.length === 0) continue;
    let widestIdx = 0;
    for (let idx = 1; idx < lineBoxes.length; idx++) {
      const w = lineBoxes[idx]!.box.x1 - lineBoxes[idx]!.box.x0;
      const bestW = lineBoxes[widestIdx]!.box.x1 - lineBoxes[widestIdx]!.box.x0;
      if (w > bestW) widestIdx = idx;
    }
    const target = lineBoxes[widestIdx]!;
    target.label = issueToken(match.value, match.kind);
    const room = computeWideningRoom(lines, target.box);
    target.lo = room.lo;
    target.hi = room.hi;
    patches.push(...lineBoxes);
  }
  return patches;
}

export interface RedactImageOutcome {
  ok: boolean;
  mediaType: string;
  dataUrl: string;
  redactedCount: number;
  unreadReason?: string;
  engineName?: string;
}

const ocrSemaphore = new AsyncSemaphore(2);
const ocrLayoutCache = new BoundedLruCache<string, OcrLine[]>(64);
const redactedOutputCache = new BoundedLruCache<string, { mediaType: string; dataUrl: string }>(64);

onPrivacyOcrEngineChanged(() => {
  ocrLayoutCache.clear();
  redactedOutputCache.clear();
});

export function clearPrivacyImageRedactionCaches(): void {
  ocrLayoutCache.clear();
  redactedOutputCache.clear();
}

export async function redactImageDataUrl(input: {
  dataUrl: string;
  mediaType: string;
  policy: PrivacyPolicy;
  issueToken: (value: string, kind: string) => string;
  ocrEngine?: PrivacyImageOcrEngine;
  signal?: AbortSignal;
}): Promise<RedactImageOutcome> {
  const unread = (reason: string, engineName?: string): RedactImageOutcome => ({
    ok: false,
    mediaType: input.mediaType,
    dataUrl: input.dataUrl,
    redactedCount: 0,
    unreadReason: reason,
    ...(engineName ? { engineName } : {}),
  });
  input.signal?.throwIfAborted();
  const parsed = parseImageDataUrl(input.dataUrl);
  if (!parsed) return unread("Invalid image data URL");
  const guard = validateImageBytes(parsed.bytes);
  if (!guard.ok) return unread(guard.reason);
  if (guard.format === "webp") return unread("WebP image cannot be decoded for local OCR");
  const ocr = input.ocrEngine ?? (await getPrivacyImageOcrEngine());
  if (!ocr) return unread("No local OCR engine available on this host");
  const hash = createHash("sha256").update(parsed.bytes).digest("hex");
  const layoutKey = `${ocr.name}:${hash}`;
  let decoded: Awaited<ReturnType<typeof Jimp.read>> | undefined;
  let lines = ocrLayoutCache.get(layoutKey);
  if (!lines) {
    try {
      lines = await ocrSemaphore.run(async () => {
        decoded = await Jimp.read(parsed.bytes);
        const pngBytes =
          guard.format === "png" ? parsed.bytes : await decoded.getBuffer(JimpMime.png);
        return ocr.read(pngBytes, decoded.bitmap.width, decoded.bitmap.height, input.signal);
      }, input.signal);
      ocrLayoutCache.set(layoutKey, lines);
    } catch (error) {
      if (input.signal?.aborted) throw error;
      return unread(error instanceof Error ? error.message : String(error), ocr.name);
    }
  }
  const patches = computeRedactionPatches(lines, input.policy, input.issueToken);
  if (patches.length === 0) {
    return { ok: true, mediaType: input.mediaType, dataUrl: input.dataUrl, redactedCount: 0, engineName: ocr.name };
  }
  const outKey = `${hash}:${JSON.stringify(patches)}`;
  const cachedOut = redactedOutputCache.get(outKey);
  if (cachedOut) {
    return {
      ok: true,
      mediaType: cachedOut.mediaType,
      dataUrl: cachedOut.dataUrl,
      redactedCount: patches.length,
      engineName: ocr.name,
    };
  }
  try {
    const img = decoded ?? (await Jimp.read(parsed.bytes));
    const bitmap = img.bitmap;
    const finalBoxes: PixelRect[] = [];
    for (const patch of patches) {
      const origH = Math.max(1, patch.box.y1 - patch.box.y0);
      const grow = Math.max(2, Math.round(origH * 0.2));
      let rect: PixelRect = {
        x0: patch.box.x0 - grow,
        y0: patch.box.y0 - grow,
        x1: patch.box.x1 + grow,
        y1: patch.box.y1 + grow,
      };
      if (patch.label) {
        rect = widenBoxForLabel(
          rect,
          origH,
          patch.label.length,
          Math.max(patch.lo + grow, 0),
          Math.min(patch.hi - grow, bitmap.width),
        );
      }
      rect = {
        x0: Math.max(0, rect.x0),
        y0: Math.max(0, rect.y0),
        x1: Math.min(bitmap.width, rect.x1),
        y1: Math.min(bitmap.height, rect.y1),
      };
      paintRedactionBlackBox(bitmap, rect);
      finalBoxes.push(rect);
    }
    for (let i = 0; i < patches.length; i++) {
      const label = patches[i]!.label;
      if (label) drawRedactionLabel(bitmap, finalBoxes[i]!, label);
    }
    const outMime =
      guard.format === "jpeg"
        ? JimpMime.jpeg
        : guard.format === "gif"
          ? JimpMime.gif
          : JimpMime.png;
    const outBuf =
      outMime === JimpMime.jpeg
        ? await img.getBuffer(JimpMime.jpeg, { quality: 92 })
        : await img.getBuffer(outMime);
    const outDataUrl = `data:${outMime};base64,${outBuf.toString("base64")}`;
    redactedOutputCache.set(outKey, { mediaType: outMime, dataUrl: outDataUrl });
    return {
      ok: true,
      mediaType: outMime,
      dataUrl: outDataUrl,
      redactedCount: patches.length,
      engineName: ocr.name,
    };
  } catch (error) {
    return unread(error instanceof Error ? error.message : String(error), ocr.name);
  }
}
