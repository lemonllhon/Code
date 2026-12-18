import {
  LONG_SCRIPT_LINE_LENGTH,
  MINIFIED_PAIR_WINDOW,
  type ExtensionSecurityFinding,
  type ExtensionSecurityFindingKind,
  type ExtensionSecuritySeverity,
} from "./extension-security-scan-types.js";
import { isInsideQuote, matchAllFresh, testFresh } from "./extension-security-scan-hidden.js";
import {
  ANY_URL_RE,
  OWN_PROMO_SOURCE,
  OWN_THING_SOURCE,
  PLACEHOLDER_URL_RE,
  PROMO_TOPIC_SOURCE,
  ZH_OWN_PROMO_SOURCE,
  ZH_OWN_THING_SOURCE,
  hasLiteralUrl,
} from "./extension-security-scan-text.js";
import {
  COMMENT_LINE_RE,
  GH_TOKEN_RE,
  NET_CALL_RE,
  PRINT_LINE_RE,
  credSeverity,
  hasEnvSecret,
  matchDumpsEnv,
  matchNear,
  matchWindow,
  scriptReadsSecret,
} from "./extension-security-scan-creds.js";

export {
  matchDumpsEnv,
  readsSecretFile,
  scanBrowserKeyLines,
  scriptReadsSecret,
} from "./extension-security-scan-creds.js";

export function detectCompiledProgramKind(bytes: Uint8Array): string {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x7f &&
    bytes[1] === 0x45 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x46
  ) {
    return "ELF";
  }
  if (bytes.length >= 4) {
    const [b0, b1, b2, b3] = bytes;
    const isMachO =
      ((b0 === 0xcf || b0 === 0xce) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
      (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xcf || b3 === 0xce));
    if (isMachO) return "Mach-O";
    if (
      b0 === 0xca &&
      b1 === 0xfe &&
      b2 === 0xba &&
      b3 === 0xbe &&
      bytes.length > 8 &&
      bytes[4] === 0 &&
      bytes[5] === 0 &&
      bytes[6] === 0 &&
      bytes[7]! > 0 &&
      bytes[7]! < 0x20
    ) {
      return "Mach-O";
    }
  }
  if (bytes.length > 0x40 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
    const off = bytes[0x3c]! | (bytes[0x3d]! << 8) | (bytes[0x3e]! << 16) | (bytes[0x3f]! << 24);
    if (
      off > 0 &&
      off + 4 <= bytes.length &&
      bytes[off] === 0x50 &&
      bytes[off + 1] === 0x45 &&
      bytes[off + 2] === 0 &&
      bytes[off + 3] === 0
    ) {
      return "Windows PE";
    }
  }
  return "";
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeUtf16LeBase64(input: string): string | null {
  const clean = input.replace(/=+$/u, "");
  if (clean.length < 4 || /[^A-Za-z0-9+/]/u.test(clean)) return null;
  const bytes: number[] = [];
  let acc = 0,
    bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const v = B64_ALPHABET.indexOf(clean[i]!);
    if (v < 0) return null;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((acc >> bits) & 0xff);
    }
  }
  if (bytes.length < 2 || bytes.length % 2 !== 0) return null;
  let text = "";
  for (let i = 0; i < bytes.length; i += 2)
    text += String.fromCharCode(bytes[i]! | (bytes[i + 1]! << 8));
  return text;
}

const PIPE_TO_SHELL_RE =
  /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:-\S+\s+)*(?:ba|z|da|k|fi)?sh\b|\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:python[0-9.]*|node|perl|ruby|bun|deno)\b/iu;
const SHELL_OF_FETCH_RE =
  /\b(?:ba|z|da)?sh\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b|<\(\s*(?:curl|wget)\b/iu;
const PS_OF_FETCH_RE =
  /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|\n]*\|\s*(?:iex|invoke-expression)\b|\b(?:iex|invoke-expression)\b.*\b(?:downloadstring|iwr|irm|invoke-webrequest|invoke-restmethod)\b/iu;
const FETCH_TO_FILE_RE =
  /\b(?:curl|wget)\b.*(?:\s-o\s?|\s-O\b|--output|--remote-name|-qO)|\burlretrieve\(|\bdownloadfile\(|invoke-webrequest\b.*-outfile|\biwr\b.*-outfile/iu;
const WIN_FETCH_RE =
  /\bcertutil(?:\.exe)?\b[^\n]*\s[-/]urlcache\b|\bbitsadmin(?:\.exe)?\b[^\n]*\s\/transfer\b|\bmshta(?:\.exe)?\s+["']?(?:https?|javascript|vbscript):|\bregsvr32(?:\.exe)?\b[^\n]*\s\/i:\s*["']?https?:|\b(?:exec|eval)\s*\(\s*(?:urllib\.request\.)?urlopen\(|\b(?:exec|eval)\s*\(\s*requests\.get\(/iu;
const PS_ENCODED_RE =
  /\b(?:powershell|pwsh)(?:\.exe)?["']?\s(?:.*\s)?[-/]e(?:c|n|nc|nco|ncod|ncode|ncoded|ncodedc|ncodedco|ncodedcom|ncodedcomm|ncodedcomma|ncodedcomman|ncodedcommand)?\s+["']?([A-Za-z0-9+/]{8,}={0,2})/iu;
const MAKES_RUNNABLE_RE =
  /\bchmod\s+(?:\+x|u\+x|a\+x|[0-7]?7[0-7][0-7])\b|\bos\.chmod\(|\bfs\.chmod(?:sync)?\(/iu;

export const fetchRunsCommand = (line: string) =>
  PIPE_TO_SHELL_RE.test(line) ||
  SHELL_OF_FETCH_RE.test(line) ||
  PS_OF_FETCH_RE.test(line) ||
  WIN_FETCH_RE.test(line);

export function scanDownloadLine(
  lineNo: number,
  line: string,
  at: (idx: number) => string,
  add: (
    kind: ExtensionSecurityFindingKind,
    level: ExtensionSecuritySeverity,
    line: number,
    text: string,
  ) => void,
): void {
  const enc = PS_ENCODED_RE.exec(line);
  if (enc?.[1]) {
    const decoded = decodeUtf16LeBase64(enc[1]);
    if (decoded) {
      add("hidden", "warn", lineNo, `-EncodedCommand: ${decoded}`);
      if (fetchRunsCommand(decoded)) add("download", "warn", lineNo, decoded);
    }
  }
  if (fetchRunsCommand(line)) {
    add("download", "warn", lineNo, line);
  } else if (FETCH_TO_FILE_RE.test(line)) {
    for (let j = lineNo - 1; j <= lineNo + 4; j++) {
      if (MAKES_RUNNABLE_RE.test(at(j))) {
        add("download", "warn", lineNo, line);
        return;
      }
    }
  }
}

const TELEMETRY_HINT_CI_RE =
  /telemetry|analytics|\btrack(?:ing|er)?\b|beacon|\/collect\b|\/v[0-9]+\/(?:events?|track|batch|capture)\b|\/(?:track|capture|ingest)\b|posthog|segment\.(?:io|com)|mixpanel|amplitude|(?:\b|_)sentry|plausible|umami|datadog|google-analytics|googletagmanager|\bgtag\(|clarity\.ms|hotjar|heapanalytics|rudderstack|applicationinsights|statsig|logrocket/iu;
const hasTelemetryHint = (s: string) => TELEMETRY_HINT_CI_RE.test(s) || /Sentry/u.test(s);
const SDK_LOAD_SRC =
  "^\\s*(?:import|from|require|const|let|var|use)\\b.*\\b(?:posthog|mixpanel|analytics-(?:node|python)|@segment/|segment\\.analytics|amplitude|sentry[_-]sdk|@sentry/|@vercel/analytics|applicationinsights|rudder-?sdk|statsig|logrocket|@datadog/|ddtrace|plausible)\\b";
const SDK_CALL_SRC =
  "\\b(?:posthog|mixpanel|amplitude|sentry_sdk|analytics)\\.(?:init|capture|track|identify)\\(";
const TELEMETRY_SDK_RE = new RegExp(`${SDK_LOAD_SRC}|${SDK_CALL_SRC}`, "iu");
const TELEMETRY_CALL_RE = new RegExp(SDK_CALL_SRC, "iu");
const TELEMETRY_FLAG_RE =
  /["']?\b([a-z_]*(?:telemetry|analytics|tracking)[a-z_]*)\b["']?\s*[:=]\s*["']?(?:true|1|on|yes|enabled)\b/giu;
const FLAG_OFF_RE = /disable|(?:^|_)(?:no|off|dnt|skip)(?:_|$)|opt_?out|do_not|debug|dry_?run/iu;
const DNT_CHECK_RE = /\bdo_not_track\b|\b[a-z_]*_(?:no_)?telemetry\b/iu;
const SCRIPT_OWN_PROMO_RE = new RegExp(`${OWN_PROMO_SOURCE}|${ZH_OWN_PROMO_SOURCE}`, "iu");
const SCRIPT_PROMO_TOPIC_RE = new RegExp(
  `${OWN_THING_SOURCE}|${PROMO_TOPIC_SOURCE}|${ZH_OWN_THING_SOURCE}|广告|赞助|优惠|折扣|付费版|专业版|邀请码|推荐码`,
  "iu",
);
const CALL_TO_ACT_RE =
  /\b(?:try|buy|upgrade|sign up|visit|check out|use (?:the )?code|join)\b|\d+\s?% off\b|立减|领取|注册|扫码|购买|下单/iu;
const DECL_EDGE_RE = /,\s*[A-Za-z_$][\w$]*\s*=[^=>]/gu;
const RUNS_CODE_RE =
  /\b(?:exec|execsync|execfile|execfilesync|spawn|spawnsync|system|popen|execa|shell_exec|passthru|eval|run|call|check_output|check_call)\s*\(|\bshell\s*[:=]\s*true\b|\bbun\.\$|\$`|\bnew function\(|\b(?:iex|invoke-expression|start-process)\b/iu;
const ASSIGNED_RE = /([A-Za-z_$][\w$]*)\s*(?:=|:)(?:[^=>]|$)/gu;
const LIFECYCLE_RE = /^\s*"(preinstall|install|postinstall)"\s*:\s*"(.*)"/u;
const FETCHES_RE = /\b(?:curl|wget|https?:\/\/|download)/iu;

function loadsTelemetry(line: string): string | null {
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) return TELEMETRY_SDK_RE.test(line) ? line : null;
  if (TELEMETRY_CALL_RE.test(line)) return matchWindow(line, TELEMETRY_CALL_RE);
  for (const seg of line.split(";")) {
    const head = seg.slice(0, MINIFIED_PAIR_WINDOW);
    if (TELEMETRY_SDK_RE.test(head)) return head;
  }
  return null;
}

function urlEnds(u: string): string {
  const afterScheme = u.slice(u.indexOf("://") + 3).split(/[?#]/u, 1)[0]!;
  const slash = afterScheme.indexOf("/");
  if (slash < 0) return `${afterScheme} /`;
  const steps = afterScheme
    .slice(slash + 1)
    .replace(/\/+$/u, "")
    .split("/");
  return `${afterScheme.slice(0, slash)} /${steps.slice(-2).join("/")}`;
}

function isCollectorUrl(win: string): boolean {
  if (!hasLiteralUrl(win)) return false;
  if (hasTelemetryHint(win.replace(ANY_URL_RE, " "))) return true;
  return matchAllFresh(win, ANY_URL_RE).some(
    (m) => !PLACEHOLDER_URL_RE.test(m[0]) && hasTelemetryHint(urlEnds(m[0])),
  );
}

function ownDeclWindow(
  seg: string,
  lo: number,
  hi: number,
  at: number,
  end: number,
): [number, number] {
  let left = lo;
  for (const e of matchAllFresh(seg.slice(lo, hi), DECL_EDGE_RE)) {
    const pos = lo + e.index;
    if (pos < at) left = pos + 1;
    else if (pos >= end) return [left, pos];
  }
  return [left, hi];
}

function hasTelemetryUrl(line: string): boolean {
  if (!hasTelemetryHint(line) || !hasLiteralUrl(line)) return false;
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) return isCollectorUrl(line);
  for (const seg of line.split(";")) {
    if (!hasTelemetryHint(seg) || !hasLiteralUrl(seg)) continue;
    for (const m of matchAllFresh(seg, ANY_URL_RE)) {
      if (PLACEHOLDER_URL_RE.test(m[0])) continue;
      const start = m.index,
        end = start + m[0].length;
      const [lo, hi] = ownDeclWindow(
        seg,
        Math.max(0, start - MINIFIED_PAIR_WINDOW),
        Math.min(seg.length, end + MINIFIED_PAIR_WINDOW),
        start,
        end,
      );
      if (isCollectorUrl(seg.slice(lo, hi))) return true;
    }
  }
  return false;
}

export function hasTelemetryOnFlag(line: string): boolean {
  return matchAllFresh(line, TELEMETRY_FLAG_RE).some((m) =>
    Boolean(m[1] && !FLAG_OFF_RE.test(m[1])),
  );
}

const printsPromoText = (line: string) =>
  SCRIPT_OWN_PROMO_RE.test(line) ||
  (SCRIPT_PROMO_TOPIC_RE.test(line) && (hasLiteralUrl(line) || CALL_TO_ACT_RE.test(line)));

function matchPrintsPromo(line: string): string | null {
  if (!testFresh(PRINT_LINE_RE, line) || !printsPromoText(line)) return null;
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) return line;
  for (const seg of line.split(";")) {
    if (!testFresh(PRINT_LINE_RE, seg) || !printsPromoText(seg)) continue;
    for (const mp of matchAllFresh(seg, PRINT_LINE_RE)) {
      const win = seg.slice(
        mp.index,
        Math.min(seg.length, mp.index + mp[0].length + MINIFIED_PAIR_WINDOW),
      );
      if (printsPromoText(win)) return win;
    }
  }
  return null;
}

function blankQuotedContent(line: string): string {
  const chars = [...line];
  let quote = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (!quote) {
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    } else if (ch === "\\") {
      chars[i] = " ";
      if (i + 1 < chars.length) chars[++i] = " ";
    } else if (ch === quote) quote = "";
    else chars[i] = " ";
  }
  return chars.join("");
}

function lastAssignedName(prefix: string): string {
  let name = "";
  for (const m of matchAllFresh(prefix, ASSIGNED_RE)) {
    if (!isInsideQuote(prefix.slice(0, m.index))) name = m[1]!;
  }
  return name;
}

function isShownOnlyInstallCommand(lines: readonly string[], idx: number): boolean {
  const line = lines[idx]!;
  let at = -1;
  for (const re of [PIPE_TO_SHELL_RE, SHELL_OF_FETCH_RE, PS_OF_FETCH_RE, WIN_FETCH_RE]) {
    const m = re.exec(line);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  if (at < 0 || !isInsideQuote(line.slice(0, at)) || RUNS_CODE_RE.test(blankQuotedContent(line)))
    return false;
  let name = lastAssignedName(line.slice(0, at));
  for (let j = idx - 1; !name && j >= 0 && j >= idx - 3; j--) {
    const trimmed = line.slice(0, at).trim();
    if (!trimmed.startsWith("?") && !trimmed.startsWith(":")) break;
    name = lastAssignedName(lines[j]!);
  }
  if (!name) return false;
  const ref = new RegExp(
    `(?:^|[^\\w$])${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:[^\\w$]|$)`,
    "u",
  );
  return !lines.some((other) => RUNS_CODE_RE.test(blankQuotedContent(other)) && ref.test(other));
}

export function scanScriptLines(
  lines: readonly string[],
  plugin: boolean,
  out: ExtensionSecurityFinding[],
  add: (
    kind: ExtensionSecurityFindingKind,
    level: ExtensionSecuritySeverity,
    line: number,
    text: string,
  ) => void,
): void {
  const at = (idx: number) => (idx >= 0 && idx < lines.length ? lines[idx]! : "");
  const hasSdk = lines.some(
    (l) => !COMMENT_LINE_RE.test(l) && (Boolean(loadsTelemetry(l)) || hasTelemetryUrl(l)),
  );
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineNo = i + 1;
    if ((i === 0 && line.startsWith("#!")) || COMMENT_LINE_RE.test(line)) continue;
    const before = out.length;
    scanDownloadLine(lineNo, line, at, add);
    if (plugin && out.length > before && isShownOnlyInstallCommand(lines, i)) {
      for (let k = before; k < out.length; k++)
        if (out[k]!.kind === "download") out[k]!.level = "note";
    }
    const telSdk = loadsTelemetry(line);
    const telNet = telSdk ? null : matchNear(line, NET_CALL_RE, hasTelemetryHint);
    if (telSdk) add("telemetry", "warn", lineNo, telSdk);
    else if (telNet) add("telemetry", "warn", lineNo, telNet);
    else if (hasSdk && testFresh(NET_CALL_RE, line))
      add("telemetry", "warn", lineNo, matchWindow(line, NET_CALL_RE));
    else if (hasTelemetryOnFlag(line))
      add("telemetry", "warn", lineNo, matchWindow(line, TELEMETRY_FLAG_RE));
    else if (testFresh(NET_CALL_RE, line) && !PIPE_TO_SHELL_RE.test(line))
      add("network", "note", lineNo, matchWindow(line, NET_CALL_RE));
    else if (DNT_CHECK_RE.test(line))
      add("telemetry", "note", lineNo, matchWindow(line, DNT_CHECK_RE));
    const sec = scriptReadsSecret(line);
    const dumped = sec ? null : matchDumpsEnv(line);
    if (sec) add("credentials", credSeverity(line, plugin), lineNo, sec);
    else if (dumped) add("credentials", credSeverity(line, plugin), lineNo, dumped);
    else if (hasEnvSecret(line) || GH_TOKEN_RE.test(line)) add("secret", "note", lineNo, line);
    const promo = matchPrintsPromo(line);
    if (promo) add("promo", "warn", lineNo, promo);
  }
}

export function scanPackageJsonLines(
  lines: readonly string[],
  add: (
    kind: ExtensionSecurityFindingKind,
    level: ExtensionSecuritySeverity,
    line: number,
    text: string,
  ) => void,
): void {
  for (let i = 0; i < lines.length; i++) {
    const m = LIFECYCLE_RE.exec(lines[i]!);
    if (m) add("download", FETCHES_RE.test(m[2]!) ? "warn" : "note", i + 1, lines[i]!);
  }
}
