import type {
  ExtensionSecurityFinding,
  ExtensionSecurityMcpConfig,
} from "./extension-security-scan-types.js";
import { formatSecuritySnippet } from "./extension-security-scan-hidden.js";
import {
  matchDumpsEnv,
  scanDownloadLine,
  scriptReadsSecret,
} from "./extension-security-scan-code.js";

const PLAIN_URL_RE = /\b(?:http|ws):\/\/[^\s"'<>]+/giu;
const SECRET_WORD_RE =
  /api[_-]?key|token|secret|password|passwd|credential|cookie|private[_-]?key|access[_-]?key|(?:^|[_-])auth(?:[_-]|$)|authorization/iu;
const NPM_VALUE_FLAGS = new Set([
  "--registry",
  "--cache",
  "--userconfig",
  "--prefix",
  "-w",
  "--workspace",
  "--cwd",
  "--backend",
  "--install-strategy",
]);
const PY_VALUE_FLAGS = new Set([
  "--python",
  "-p",
  "--index-url",
  "-i",
  "--extra-index-url",
  "--index",
  "--default-index",
  "--with",
  "--with-editable",
  "--with-requirements",
  "--constraints",
  "--overrides",
  "--cache-dir",
  "--directory",
  "--project",
  "--config-file",
]);
const NPM_NAME_RE = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*)(?:@(.+))?$/u;
const EXACT_VERSION_RE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/u;
const COMMIT_REF_RE = /[#@](?:[0-9a-f]{64}|[0-9a-f]{40})\b/iu;
const PY_NAME_RE =
  /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(?:(==|@)\s*([^,;\s]+)|[<>=!~].*)?$/u;
const PY_VERSION_RE = /^v?\d+(?:\.\d+)*(?:[a-z0-9.+!-]*)$/u;

export interface ParsedPackageRunner {
  tool: string;
  pypi: boolean;
  spec: string;
  name: string;
  version: string;
  pinned: boolean;
}

export function isSecretVariableName(name: string): boolean {
  return SECRET_WORD_RE.test(name);
}

function isLoopbackHost(rawHost: string): boolean {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/\.$/u, "")
    .replace(/^\[|\]$/gu, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "::" || host === "0.0.0.0") return true;
  if (/^127\.(?:\d{1,3})\.(?:\d{1,3})\.(?:\d{1,3})$/u.test(host)) return true;
  return false;
}

export function isPlainRemoteUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "ws:") return false;
    return !isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

export function redactUrlForDisplay(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.username = "";
    u.password = "";
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return raw;
  }
}

function programBaseName(cmd: string): string {
  const base = cmd
    .trim()
    .replace(/^.*[/\\]/u, "")
    .toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat|com)$/u, "");
}

function unwrapCmdShell(cmd: string, args: readonly string[]): [string, readonly string[]] {
  const prog = programBaseName(cmd);
  if (prog !== "cmd") return [cmd, args];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!.toLowerCase();
    if (flag === "/c" || flag === "/k") {
      if (i + 1 < args.length) return [args[i + 1]!, args.slice(i + 2)];
      break;
    }
  }
  return [cmd, args];
}

function isLocalPackageSpec(spec: string): boolean {
  return (
    spec.startsWith(".") ||
    spec.startsWith("/") ||
    spec.startsWith("\\") ||
    spec.startsWith("file:") ||
    /^[A-Za-z]:[/\\]/u.test(spec)
  );
}

function parsePyRunner(
  tool: string,
  args: readonly string[],
  specFlag: string,
): ParsedPackageRunner | null {
  let spec = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      if (i + 1 < args.length && !spec) spec = args[i + 1]!;
      break;
    }
    if (a.startsWith(`${specFlag}=`)) {
      spec = a.slice(specFlag.length + 1);
      continue;
    }
    if (a === specFlag) {
      if (i + 1 < args.length) spec = args[++i]!;
      continue;
    }
    if (PY_VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (!spec) spec = a;
    break;
  }
  if (!spec || isLocalPackageSpec(spec)) return null;
  if (/^(?:git\+|https?:\/\/)/iu.test(spec)) {
    return { tool, pypi: true, spec, name: spec, version: "", pinned: COMMIT_REF_RE.test(spec) };
  }
  const m = PY_NAME_RE.exec(spec);
  if (!m)
    return { tool, pypi: true, spec, name: spec, version: "", pinned: COMMIT_REF_RE.test(spec) };
  const name = m[1]!;
  const op = m[3] ?? "";
  const ver = m[4] ?? "";
  if (op === "==" && PY_VERSION_RE.test(ver)) {
    return { tool, pypi: true, spec, name, version: ver, pinned: true };
  }
  if (op === "@") {
    return { tool, pypi: true, spec, name, version: "", pinned: COMMIT_REF_RE.test(ver) };
  }
  return { tool, pypi: true, spec, name, version: "", pinned: false };
}

export function parsePackageRunner(
  command: string,
  args: readonly string[] = [],
): ParsedPackageRunner | null {
  const [rawCmd, rawArgs] = unwrapCmdShell(command, args);
  let tool = programBaseName(rawCmd);
  let rest = rawArgs;
  const hasSub = (...subs: string[]) => rest.length > 0 && subs.includes(rest[0]!);
  if (tool === "npx" || tool === "bunx" || tool === "pnpx") {
    // 常见 npm 执行器
  } else if (
    (tool === "bun" && hasSub("x")) ||
    (tool === "npm" && hasSub("exec", "x")) ||
    ((tool === "pnpm" || tool === "yarn") && hasSub("dlx"))
  ) {
    tool = `${tool} ${rest[0]!}`;
    rest = rest.slice(1);
  } else if (
    tool === "uvx" ||
    (tool === "uv" && rest.length > 1 && rest[0] === "tool" && rest[1] === "run")
  ) {
    if (tool === "uv") {
      tool = "uv tool run";
      rest = rest.slice(2);
    }
    return parsePyRunner(tool, rest, "--from");
  } else if (tool === "pipx" && hasSub("run")) {
    return parsePyRunner("pipx run", rest.slice(1), "--spec");
  } else {
    return null;
  }

  let spec = "";
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--") {
      if (i + 1 < rest.length && !spec) spec = rest[i + 1]!;
      break;
    }
    if (a.startsWith("--package=") || a.startsWith("-p=")) {
      spec = a.slice(a.indexOf("=") + 1);
      continue;
    }
    if (a === "-p" || a === "--package") {
      if (i + 1 < rest.length) spec = rest[++i]!;
      continue;
    }
    if (a === "-c" || a === "--call") return null;
    if (NPM_VALUE_FLAGS.has(a)) {
      i++;
      continue;
    }
    if (a.startsWith("-")) continue;
    if (!spec) spec = a;
    break;
  }
  if (!spec || isLocalPackageSpec(spec)) return null;
  const npmMatch = NPM_NAME_RE.exec(spec);
  if (npmMatch) {
    const name = npmMatch[1]!;
    const version = npmMatch[2] ?? "";
    const pinned = EXACT_VERSION_RE.test(version);
    return { tool, pypi: false, spec, name, version: pinned ? version : "", pinned };
  }
  return { tool, pypi: false, spec, name: spec, version: "", pinned: COMMIT_REF_RE.test(spec) };
}

function formatCommandLine(command: string, args: readonly string[]): string {
  return [command, ...args]
    .map((part) => (!part || /[\s\t]/u.test(part) ? `"${part}"` : part))
    .join(" ");
}

export function scanMcpServerConfigFindings(
  config: ExtensionSecurityMcpConfig,
): ExtensionSecurityFinding[] {
  const out: ExtensionSecurityFinding[] = [];
  const command = config.command?.trim() ?? "";
  const args = config.args ?? [];
  if (command) {
    const line = formatCommandLine(command, args);
    const addCmd = (
      kind: ExtensionSecurityFinding["kind"],
      level: ExtensionSecurityFinding["level"],
      _line: number,
      text: string,
    ) => {
      out.push({ kind, level, file: "command", text: formatSecuritySnippet(text) });
    };
    scanDownloadLine(1, line, () => "", addCmd);
    if (scriptReadsSecret(line) || matchDumpsEnv(line)) {
      out.push({
        kind: "credentials",
        level: "warn",
        file: "command",
        text: formatSecuritySnippet(line),
      });
    }
    for (const arg of args) {
      for (const m of arg.matchAll(PLAIN_URL_RE)) {
        if (isPlainRemoteUrl(m[0])) {
          out.push({
            kind: "plain",
            level: "warn",
            file: "command",
            text: formatSecuritySnippet(redactUrlForDisplay(m[0])),
          });
        }
      }
    }
    const runner = parsePackageRunner(command, args);
    if (runner && !runner.pinned) {
      out.push({
        kind: "unpinned",
        level: "note",
        file: "command",
        text: formatSecuritySnippet(`${runner.tool} ${runner.spec}`),
      });
    }
  }
  if (config.url && isPlainRemoteUrl(config.url)) {
    out.push({
      kind: "plain",
      level: "warn",
      file: "url",
      text: formatSecuritySnippet(redactUrlForDisplay(config.url)),
    });
  }
  // 环境变量与请求头绝不引用值，只披露敏感键名。
  for (const key of Object.keys(config.env ?? {}).sort()) {
    if (config.env?.[key] && isSecretVariableName(key)) {
      out.push({ kind: "secret", level: "note", file: "env", text: key });
    }
  }
  for (const key of Object.keys(config.headers ?? {}).sort()) {
    if (
      config.headers?.[key] &&
      (isSecretVariableName(key) || key.toLowerCase() === "authorization")
    ) {
      out.push({ kind: "secret", level: "note", file: "headers", text: key });
    }
  }
  return out;
}
