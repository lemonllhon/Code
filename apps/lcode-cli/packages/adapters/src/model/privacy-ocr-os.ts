import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PixelRect } from "./privacy-image-font.js";

const execFileAsync = promisify(execFile);
const OCR_TIMEOUT_MS = 30_000;

export interface OcrWord {
  text: string;
  box: PixelRect;
  space: boolean;
  edges?: number[];
}

export type OcrLine = OcrWord[];

export interface PrivacyImageOcrEngine {
  readonly name: string;
  read(pngBytes: Buffer, width: number, height: number, signal?: AbortSignal): Promise<OcrLine[]>;
}

function isUnspacedChar(ch: string): boolean {
  const u = ch.codePointAt(0) ?? 0;
  return (
    (u >= 0x3040 && u <= 0x30ff) ||
    (u >= 0x3400 && u <= 0x4dbf) ||
    (u >= 0x4e00 && u <= 0x9fff) ||
    (u >= 0xac00 && u <= 0xd7af) ||
    (u >= 0x1100 && u <= 0x11ff) ||
    (u >= 0x3130 && u <= 0x318f) ||
    (u >= 0xf900 && u <= 0xfaff) ||
    (u >= 0x20000 && u <= 0x3ffff)
  );
}

export function shouldSpaceBetween(prev: string, next: string): boolean {
  const prevChars = [...prev];
  const nextChars = [...next];
  const last = prevChars[prevChars.length - 1];
  const first = nextChars[0];
  if (!last || !first) return true;
  return !isUnspacedChar(last) || !isUnspacedChar(first);
}

const WINRT_OCR_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function AwaitWinRT($op, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait()
  return $task.Result
}
$file = AwaitWinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:LCODE_OCR_IMAGE)) ([Windows.Storage.StorageFile])
$stream = AwaitWinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = AwaitWinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bmp = AwaitWinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engines = New-Object System.Collections.ArrayList
try {
  $enLang = New-Object Windows.Globalization.Language('en-US')
  if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($enLang)) {
    $e = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($enLang)
    if ($e) { [void]$engines.Add($e) }
  }
} catch {}
$profileEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($profileEngine) {
  $dup = $false
  foreach ($x in $engines) { if ($x.RecognizerLanguage.LanguageTag -eq $profileEngine.RecognizerLanguage.LanguageTag) { $dup = $true } }
  if (-not $dup) { [void]$engines.Add($profileEngine) }
}
if ($engines.Count -eq 0) { throw 'No Windows OCR language installed' }
$lines = New-Object System.Collections.ArrayList
foreach ($eng in $engines) {
  $res = AwaitWinRT ($eng.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
  foreach ($line in $res.Lines) {
    $words = New-Object System.Collections.ArrayList
    foreach ($w in $line.Words) {
      if ([string]::IsNullOrEmpty($w.Text)) { continue }
      $r = $w.BoundingRect
      [void]$words.Add(@{ t = $w.Text; x = $r.X; y = $r.Y; w = $r.Width; h = $r.Height })
    }
    if ($words.Count -gt 0) { [void]$lines.Add($words) }
  }
}
$stream.Dispose()
$bmp.Dispose()
ConvertTo-Json -InputObject $lines -Depth 5 -Compress
`;

const DARWIN_VISION_JXA = `
ObjC.import('Foundation');
ObjC.import('Vision');
function unspaced(c) {
  const u = c.codePointAt(0);
  return (u >= 0x3040 && u <= 0x30FF) || (u >= 0x3400 && u <= 0x4DBF) || (u >= 0x4E00 && u <= 0x9FFF) ||
    (u >= 0xAC00 && u <= 0xD7AF) || (u >= 0x1100 && u <= 0x11FF) || (u >= 0x3130 && u <= 0x318F) ||
    (u >= 0xF900 && u <= 0xFAFF) || (u >= 0x20000 && u <= 0x3FFFF);
}
function run(argv) {
  const W = Number(argv[1]), H = Number(argv[2]);
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLevel = 0;
  req.usesLanguageCorrection = false;
  const have = ObjC.deepUnwrap(req.supportedRecognitionLanguagesAndReturnError(null)) || [];
  const langs = ['en-US', 'zh-Hans'].filter(l => have.indexOf(l) >= 0);
  if (langs.length) req.recognitionLanguages = $(langs);
  const h = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(argv[0]), $({}));
  const err = Ref();
  if (!h.performRequestsError($([req]), err)) throw new Error('Vision failed');
  const res = req.results;
  const lines = [];
  for (let i = 0; i < res.count; i++) {
    const obs = res.objectAtIndex(i);
    const cand = obs.topCandidates(1);
    if (cand.count === 0) continue;
    const t = cand.objectAtIndex(0);
    const s = t.string.js;
    const words = [];
    let start = -1, space = false, pending = false;
    const flush = (end) => {
      if (start < 0) return;
      const bo = t.boundingBoxForRangeError($.NSMakeRange(start, end - start), null);
      const r = (bo && !bo.isNil()) ? bo.boundingBox : obs.boundingBox;
      words.push({ t: s.slice(start, end), s: space, x: r.origin.x * W, y: (1 - r.origin.y - r.size.height) * H, w: r.size.width * W, h: r.size.height * H });
      start = -1; space = false;
    };
    for (let j = 0; j < s.length; ) {
      const c = String.fromCodePoint(s.codePointAt(j));
      if (/\\s/.test(c)) { flush(j); pending = words.length > 0; }
      else if (unspaced(c)) { flush(j); start = j; space = pending; pending = false; flush(j + c.length); }
      else if (start < 0) { start = j; space = pending; pending = false; }
      j += c.length;
    }
    flush(s.length);
    if (words.length) lines.push(words);
  }
  return JSON.stringify(lines);
}
`;

async function withTempPng<T>(pngBytes: Buffer, fn: (filePath: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "lcode-ocr-"));
  const filePath = join(dir, "input.png");
  try {
    await writeFile(filePath, pngBytes);
    return await fn(filePath);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

interface RawOcrWord {
  t: string;
  s?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}

function normalizeRawJsonLines(rawJson: string): OcrLine[] {
  const trimmed = rawJson.trim();
  if (!trimmed || trimmed === "null") return [];
  const parsed = JSON.parse(trimmed) as RawOcrWord[][];
  if (!Array.isArray(parsed)) return [];
  const lines: OcrLine[] = [];
  for (const rawLine of parsed) {
    if (!Array.isArray(rawLine)) continue;
    const line: OcrLine = [];
    for (const item of rawLine) {
      if (!item || typeof item.t !== "string" || !item.t) continue;
      const space =
        typeof item.s === "boolean"
          ? item.s
          : line.length > 0 && shouldSpaceBetween(line[line.length - 1]!.text, item.t);
      line.push({
        text: item.t,
        space,
        box: {
          x0: Math.floor(item.x),
          y0: Math.floor(item.y),
          x1: Math.ceil(item.x + item.w),
          y1: Math.ceil(item.y + item.h),
        },
      });
    }
    if (line.length > 0) lines.push(line);
  }
  return lines;
}

export function parseTesseractTsv(tsv: string): OcrLine[] {
  const lines: OcrLine[] = [];
  let lastKey = "";
  const rows = tsv.split(/\r?\n/u);
  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i]!.split("\t");
    if (cols.length < 12 || cols[0] !== "5") continue;
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    if (![left, top, width, height].every(Number.isFinite)) continue;
    const text = cols.slice(11).join("\t").trim();
    if (!text) continue;
    const key = cols.slice(1, 5).join(".");
    if (key !== lastKey || lines.length === 0) {
      lines.push([]);
      lastKey = key;
    }
    const line = lines[lines.length - 1]!;
    line.push({
      text,
      space: line.length > 0 && shouldSpaceBetween(line[line.length - 1]!.text, text),
      box: { x0: left, y0: top, x1: left + width, y1: top + height },
    });
  }
  return lines;
}

function createWindowsOcrEngine(): PrivacyImageOcrEngine {
  return {
    name: "Windows OCR",
    async read(pngBytes, _w, _h, signal) {
      return withTempPng(pngBytes, async (filePath) => {
        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-Command", WINRT_OCR_SCRIPT],
          {
            timeout: OCR_TIMEOUT_MS,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
            signal,
            env: { ...process.env, LCODE_OCR_IMAGE: filePath },
          },
        );
        return normalizeRawJsonLines(stdout);
      });
    },
  };
}

function createDarwinVisionOcrEngine(): PrivacyImageOcrEngine {
  return {
    name: "Apple Vision",
    async read(pngBytes, width, height, signal) {
      return withTempPng(pngBytes, async (filePath) => {
        const { stdout } = await execFileAsync(
          "/usr/bin/osascript",
          ["-l", "JavaScript", "-e", DARWIN_VISION_JXA, filePath, String(width), String(height)],
          { timeout: OCR_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, signal },
        );
        return normalizeRawJsonLines(stdout);
      });
    },
  };
}

async function probeLinuxTesseractEngine(): Promise<PrivacyImageOcrEngine | undefined> {
  try {
    const { stdout } = await execFileAsync("tesseract", ["--list-langs"], { timeout: 5_000 });
    const langs = stdout
      .split(/\s+/u)
      .filter((lang) => lang === "eng" || lang === "chi_sim");
    if (langs.length === 0) return undefined;
    const langArg = langs.join("+");
    return {
      name: `Tesseract (${langArg})`,
      async read(pngBytes, _w, _h, signal) {
        return withTempPng(pngBytes, async (filePath) => {
          const { stdout: tsv } = await execFileAsync(
            "tesseract",
            [filePath, "stdout", "-l", langArg, "tsv"],
            { timeout: OCR_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, signal },
          );
          return parseTesseractTsv(tsv);
        });
      },
    };
  } catch {
    return undefined;
  }
}

let cachedSystemEngine: Promise<PrivacyImageOcrEngine | undefined> | undefined;
let testEngineOverride: PrivacyImageOcrEngine | null | undefined;
const cacheResetListeners = new Set<() => void>();

export function onPrivacyOcrEngineChanged(listener: () => void): () => void {
  cacheResetListeners.add(listener);
  return () => cacheResetListeners.delete(listener);
}

/** 测试注入用钩子：传 null 表示模拟无可用 OCR 引擎，传 undefined 恢复平台探测。 */
export function setPrivacyImageOcrEngineForTest(
  engine: PrivacyImageOcrEngine | null | undefined,
): () => void {
  const previous = testEngineOverride;
  testEngineOverride = engine;
  for (const listener of cacheResetListeners) listener();
  return () => {
    testEngineOverride = previous;
    for (const listener of cacheResetListeners) listener();
  };
}

export async function getPrivacyImageOcrEngine(): Promise<PrivacyImageOcrEngine | undefined> {
  if (testEngineOverride !== undefined) return testEngineOverride ?? undefined;
  if (!cachedSystemEngine) {
    cachedSystemEngine = (async () => {
      if (process.platform === "win32") return createWindowsOcrEngine();
      if (process.platform === "darwin") return createDarwinVisionOcrEngine();
      return probeLinuxTesseractEngine();
    })();
  }
  return cachedSystemEngine;
}
