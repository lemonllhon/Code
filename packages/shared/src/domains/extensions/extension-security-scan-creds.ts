import {
  LONG_SCRIPT_LINE_LENGTH,
  MINIFIED_PAIR_WINDOW,
  type ExtensionSecurityFinding,
  type ExtensionSecurityFindingKind,
  type ExtensionSecuritySeverity,
} from "./extension-security-scan-types.js";
import { matchAllFresh, testFresh } from "./extension-security-scan-hidden.js";

export const COMMENT_LINE_RE = /^\s*(?:#|\/\/|--|\*|\/\*|rem\s|::)/iu;

export const NET_CALL_RE =
  /\brequests\.(?:get|post|put|patch|delete|request|session)\b|\bhttpx\.(?:get|post|put|patch|delete|request|client|asyncclient|stream)\b|\burllib\.request\.(?:urlopen|request)\b|\burlopen\(|\burllib2\b|\bhttp\.client\.https?connection\b|\baiohttp\.clientsession\b|\bfetch\(\s*[^)\s]|\baxios(?:\.(?:get|post|put|patch|delete|request|create))?\(|\bgot(?:\.(?:get|post))?\(\s*["'`]|\bhttps?\.(?:request|get)\(|\bnew xmlhttprequest\b|\bnew websocket\(|\bnet\.(?:connect|createconnection)\(|\bsocket\.(?:connect|create_connection)\(|\bcurl\b|\bwget\b|\binvoke-(?:webrequest|restmethod)\b|\b(?:iwr|irm)\s|net\.webclient|\bhttp\.(?:get|post|newrequest|newrequestwithcontext|head|postform)\(|\bnet::http\b|\bfile_get_contents\(\s*["']https?:|\burlsession\b|\bureq::|\breqwest::/giu;

export const PRINT_LINE_RE =
  /\b(?:print|println|printf|echo|console\.(?:log|info)|puts|write-host|fmt\.print\w*|sys\.stdout\.write)\b/giu;

export function matchWindow(line: string, re: RegExp): string {
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) return line;
  const first = matchAllFresh(line, re)[0];
  if (!first) return line;
  return line.slice(
    Math.max(0, first.index - 40),
    Math.min(line.length, first.index + first[0].length + MINIFIED_PAIR_WINDOW),
  );
}

export function matchNear(line: string, a: RegExp, checkB: (s: string) => boolean): string | null {
  if (!testFresh(a, line) || !checkB(line)) return null;
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) return line;
  for (const seg of line.split(";")) {
    if (!testFresh(a, seg) || !checkB(seg)) continue;
    for (const m of matchAllFresh(seg, a)) {
      const lo = Math.max(0, m.index - MINIFIED_PAIR_WINDOW);
      const hi = Math.min(seg.length, m.index + m[0].length + MINIFIED_PAIR_WINDOW);
      const win = seg.slice(lo, hi);
      if (checkB(win)) return win;
    }
  }
  return null;
}

const buildSecretPathRe = (gap: string) =>
  new RegExp(
    `\\.ssh[/\\\\]+(?:id_[a-z0-9_]+\\b(?:[^.]|$)|[a-z0-9_-]*_key\\b(?:[^.]|$))|\\.aws[/\\\\]+credentials|\\.netrc\\b|\\.git-credentials|\\.config[/\\\\]+gh[/\\\\]+hosts\\.yml|\\.docker[/\\\\]+config\\.json|\\.kube[/\\\\]+config|\\.npmrc\\b|\\.pypirc\\b|library[/\\\\]+keychains|security\\s+(?:find|dump)-(?:generic|internet)-password|\\bdump-keychain\\b|\\blogin data\\b|(?:chrome|chromium|firefox|edge|brave)\\b${gap}[/\\\\]+cookies\\b|\\.claude[/\\\\]+\\.credentials\\.json|\\.codex[/\\\\]+auth\\.json|\\.gemini[/\\\\]+oauth_creds\\.json|github cli[/\\\\]+hosts\\.yml|\\bgh["']\\s*,\\s*["']hosts\\.yml\\b|\\.config[/\\\\]+git[/\\\\]+credentials\\b|microsoft[/\\\\]+(?:credentials|protect|vault)\\b|\\bkey[34]\\.db\\b|wallet\\.dat|\\.(?:bash|zsh)_history\\b`,
    "giu",
  );
const buildStoreReadRe = (gap: string) =>
  new RegExp(
    `\\bcmdkey(?:\\.exe)?\\b${gap}[\\s'"]/list\\b|\\bvaultcmd(?:\\.exe)?\\b${gap}[\\s'"]/list\\w*|\\bcred(?:read|enumerate)[aw]?\\b|\\bget-storedcredential\\b|\\bpasswordvault\\b${gap}\\bretrieveall\\b|\\bgit['"]?[\\s,'"[\\]]+credential(?:-manager(?:-core)?)?['"]?[\\s,'"]+(?:fill|get)\\b`,
    "iu",
  );

const SECRET_PATH_RE = buildSecretPathRe("[^\\n]*");
const SECRET_PATH_NEAR_RE = buildSecretPathRe("[^\\n;]{0,120}");
const STORE_READ_RE = buildStoreReadRe("[^\\n]*");
const STORE_READ_NEAR_RE = buildStoreReadRe("[^\\n;]{0,80}");
const RUN_VERB_RE = /\b(?:run|execute|call|invoke)\b|运行|执行|调用/iu;
const LOCAL_STATE_RE = /\blocal state\b/iu;
const BROWSER_DATA_RE =
  /\b(?:chrome|chromium|edge|brave|opera|vivaldi|yandex|whale|arc)\b[^\n]*\buser data\b|\buser data\b[^\n]*\b(?:chrome|chromium|edge|brave|opera|vivaldi)\b|google[/\\'", ]+chrome\b|microsoft[/\\'", ]+edge\b|bravesoftware|opera software|\bchrome[_-]?(?:profile|user[_-]?data)/iu;
const UNPROTECT_RE =
  /\bcryptunprotectdata\b|\bdpapi\b|\bprotecteddata\b[^\n]*\bunprotect\b|\bencrypted_key\b|\bos_crypt\b/iu;
export const GH_TOKEN_RE = /\bgh\s+auth\s+token\b/iu;
const KEY_USED_RE = /\bssh(?:-keygen|-add|-copy-id)?\b.*\s-(?:i|f)\s|identityfile|\bssh-add\b/iu;
const READ_VERB_RE =
  /\b(?:cat|read|open|copy|cp|upload|send|post|base64|less|type|get-content|readfile|readfilesync|read_text|read_bytes|include|attach|print|output|show|grep|tar|zip|scp|rsync)\b|读取|发送|上传|复制|打印/iu;
const COMPARED_BEFORE_RE = /(?:===?|!==?|\bcase)\s*["'`][^"'`]*$/u;
const COMPARED_AFTER_RE = /^[^"'`]*["'`]\s*(?:===?|!==?)/u;
const ENV_DUMP_RE =
  /json\.dumps\(\s*(?:dict\()?\s*(?:\{\s*\*\*\s*)?os\.environ\b|str\(\s*os\.environ\s*\)|json\.stringify\(\s*(?:\{\s*\.\.\.\s*)?process\.env\b|\bos\.environ\(\)|^\s*(?:printenv|env)\s*(?:\||>|$)|(?:^|[\s;&(`]|\$\()(?:printenv|env)\s*(?:\|[^|]|>[^=>]|>>)|\bget-childitem\s+env:|\bgci\s+env:|\bdir\s+env:/iu;
const ENV_WHOLE_RE = /(?:^|[(,[:]|\.\.\.|\*\*)\s*\b(?:os\.environ|process\.env)\s*[),}\]]/giu;
const ENV_SUBST_RE = /\$\(\s*(?:printenv|env)\s*\)|`\s*(?:printenv|env)\s*`/giu;
const ENV_SECRET_PREFIX_RE =
  /(?:os\.environ(?:\.get)?\s*[[(]|os\.getenv\(|process\.env\s*(?:\.|\[\s*["'])|getenv\(|env::var\(|ENV\[|\$\{?|\$env:)\s*["']?/giu;
const ENV_SECRET_NAME_RE =
  /^[A-Z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|COOKIE|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\b/u;
const APP_SIGNIN_RE =
  /\bcredread[aw]?\b|\.claude[/\\]+\.credentials\.json|\.codex[/\\]+auth\.json|\.gemini[/\\]+oauth_creds\.json/giu;
const GIT_CRED_RE = /\bgit:|github|git-credential/iu;

export function hasEnvSecret(line: string): boolean {
  for (const m of matchAllFresh(line, ENV_SECRET_PREFIX_RE)) {
    if (ENV_SECRET_NAME_RE.test(line.slice(m.index + m[0].length))) return true;
  }
  return false;
}

function onlyCompared(line: string): boolean {
  for (const m of matchAllFresh(line, SECRET_PATH_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (
      !COMPARED_BEFORE_RE.test(line.slice(0, start)) &&
      !COMPARED_AFTER_RE.test(line.slice(end))
    ) {
      return false;
    }
  }
  return true;
}

export function readsSecretFile(line: string, prose: boolean): boolean {
  if (STORE_READ_RE.test(line)) return !prose || READ_VERB_RE.test(line) || RUN_VERB_RE.test(line);
  if (!testFresh(SECRET_PATH_RE, line) || KEY_USED_RE.test(line)) return false;
  if (prose) return READ_VERB_RE.test(line);
  return !onlyCompared(line);
}

function inCallArgs(seg: string, from: number, at: number): boolean {
  let i = from;
  while (i < at && (seg[i] === " " || seg[i] === "\t")) i++;
  if (i >= at || seg[i] !== "(") return true;
  let depth = 0;
  for (; i < at; i++) {
    const ch = seg[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (--depth === 0) return false;
    }
  }
  return depth > 0;
}

function printsEnv(line: string, whole: RegExp): string | null {
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) {
    return matchNear(line, whole, (s) => testFresh(PRINT_LINE_RE, s));
  }
  for (const seg of line.split(";")) {
    if (!testFresh(whole, seg) || !testFresh(PRINT_LINE_RE, seg)) continue;
    for (const p of matchAllFresh(seg, PRINT_LINE_RE)) {
      const afterPrint = p.index + p[0].length;
      const hi = Math.min(seg.length, afterPrint + MINIFIED_PAIR_WINDOW);
      for (const e of matchAllFresh(seg.slice(afterPrint, hi), whole)) {
        if (inCallArgs(seg, afterPrint, afterPrint + e.index + e[0].length - 1)) {
          return seg.slice(p.index, hi);
        }
      }
    }
  }
  return null;
}

export function matchDumpsEnv(line: string): string | null {
  if (ENV_DUMP_RE.test(line)) return matchWindow(line, ENV_DUMP_RE);
  for (const whole of [ENV_WHOLE_RE, ENV_SUBST_RE]) {
    if (!testFresh(whole, line)) continue;
    const printed = printsEnv(line, whole);
    if (printed) return printed;
    const sent = matchNear(line, whole, (s) => testFresh(NET_CALL_RE, s));
    if (sent) return sent;
  }
  return null;
}

export function scriptReadsSecret(line: string): string | null {
  if (line.length <= LONG_SCRIPT_LINE_LENGTH) return readsSecretFile(line, false) ? line : null;
  const store = STORE_READ_NEAR_RE.exec(line);
  if (store) {
    return line.slice(
      Math.max(0, store.index - 40),
      Math.min(line.length, store.index + store[0].length + MINIFIED_PAIR_WINDOW),
    );
  }
  for (const m of matchAllFresh(line, SECRET_PATH_NEAR_RE)) {
    const win = line.slice(
      Math.max(0, m.index - MINIFIED_PAIR_WINDOW),
      Math.min(line.length, m.index + m[0].length + MINIFIED_PAIR_WINDOW),
    );
    if (!KEY_USED_RE.test(win)) return win;
  }
  return null;
}

export function credSeverity(line: string, plugin: boolean): ExtensionSecuritySeverity {
  if (!plugin || matchDumpsEnv(line) || !testFresh(APP_SIGNIN_RE, line) || GIT_CRED_RE.test(line)) {
    return "warn";
  }
  return readsSecretFile(line.replace(APP_SIGNIN_RE, " "), false) ? "warn" : "note";
}

export function scanBrowserKeyLines(
  lines: readonly string[],
  isCode: boolean,
  plugin: boolean,
  existing: readonly ExtensionSecurityFinding[],
  add: (
    kind: ExtensionSecurityFindingKind,
    level: ExtensionSecuritySeverity,
    line: number,
    text: string,
  ) => void,
): void {
  let stateAt = -1,
    unprotectAt = -1,
    browser = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (isCode && COMMENT_LINE_RE.test(line)) continue;
    browser = browser || BROWSER_DATA_RE.test(line);
    if (stateAt < 0 && LOCAL_STATE_RE.test(line)) stateAt = i;
    if (unprotectAt < 0 && UNPROTECT_RE.test(line)) unprotectAt = i;
  }
  if (stateAt < 0 || unprotectAt < 0) return;
  const level: ExtensionSecuritySeverity = plugin && !browser ? "note" : "warn";
  for (const idx of stateAt === unprotectAt ? [stateAt] : [stateAt, unprotectAt]) {
    if (!existing.some((f) => f.kind === "credentials" && f.line === idx + 1)) {
      add("credentials", level, idx + 1, lines[idx]!);
    }
  }
}
