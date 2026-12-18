import {
  PER_EXTENSION_FINDING_LIMIT,
  PER_FILE_KIND_LIMIT,
  type ExtensionSecurityFinding,
  type ExtensionSecurityFindingKind,
  type ExtensionSecurityMcpConfig,
  type ExtensionSecurityReport,
  type ExtensionSecurityScanMode,
  type ExtensionSecuritySeverity,
} from "./extension-security-scan-types.js";
import {
  formatSecuritySnippet,
  isInvisibleCodePoint,
  scanHiddenChars,
} from "./extension-security-scan-hidden.js";
import { isPromoLine, scanMarkdownLines } from "./extension-security-scan-text.js";
import {
  detectCompiledProgramKind,
  hasTelemetryOnFlag,
  readsSecretFile,
  scanBrowserKeyLines,
  scanDownloadLine,
  scanPackageJsonLines,
  scanScriptLines,
} from "./extension-security-scan-code.js";
import { scanMcpServerConfigFindings } from "./extension-security-scan-mcp.js";

export * from "./extension-security-scan-types.js";
export { formatSecuritySnippet, isInvisibleCodePoint };
export { isPromoLine };
export {
  isPlainRemoteUrl,
  isSecretVariableName,
  parsePackageRunner,
  redactUrlForDisplay,
} from "./extension-security-scan-mcp.js";

const SCRIPT_EXTENSIONS = new Set([
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".psm1",
  ".bat",
  ".cmd",
  ".rb",
  ".go",
  ".php",
  ".pl",
  ".lua",
  ".swift",
  ".rs",
  ".java",
  ".kt",
]);

const PACKAGE_DOC_PREFIXES = [
  "readme",
  "changelog",
  "changes",
  "history",
  "license",
  "licence",
  "contributing",
];

function normalizeRelativePath(rel: string): string {
  return rel.replaceAll("\\", "/").replace(/^\/+/u, "");
}

function fileExtension(rel: string): string {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot).toLowerCase() : "";
}

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf("/") + 1);
}

function isPackageRootDoc(rel: string): boolean {
  if (rel.includes("/")) return false;
  const lower = rel.toLowerCase();
  return PACKAGE_DOC_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function decodeStrictUtf8(bytes: Uint8Array): string | null {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function scanExtensionFile(
  relativePath: string,
  content: string | Uint8Array,
  options?: { mode?: ExtensionSecurityScanMode },
): ExtensionSecurityFinding[] {
  const rel = normalizeRelativePath(relativePath);
  const plugin = options?.mode === "plugin";
  const ext = fileExtension(rel);
  const isMarkdown = ext === ".md" || ext === ".markdown" || ext === ".mdx";
  if (ext === ".map" || (plugin && isMarkdown && isPackageRootDoc(rel))) {
    return [];
  }

  let text: string;
  if (typeof content !== "string") {
    const programKind = detectCompiledProgramKind(content);
    if (programKind) {
      return [{ kind: "program", level: "warn", file: rel, text: programKind }];
    }
    const decoded = decodeStrictUtf8(content);
    if (decoded === null) return [];
    text = decoded;
  } else {
    if (content.includes("\0")) return [];
    text = content;
  }

  const normalized = text.replace(/^\ufeff/u, "").replace(/\r\n?/gu, "\n");
  const lines = normalized.split("\n");
  const isScript =
    !isMarkdown && (SCRIPT_EXTENSIONS.has(ext) || Boolean(lines[0]?.startsWith("#!")));
  const out: ExtensionSecurityFinding[] = [];
  const add = (
    kind: ExtensionSecurityFindingKind,
    level: ExtensionSecuritySeverity,
    line: number,
    raw: string,
  ) => {
    out.push({ kind, level, file: rel, line, text: formatSecuritySnippet(raw) });
  };
  const at = (idx: number) => (idx >= 0 && idx < lines.length ? lines[idx]! : "");

  out.push(...scanHiddenChars(rel, lines, isScript));

  if (isMarkdown) {
    scanMarkdownLines(lines, {
      scanDownload: (lineNo, line) => scanDownloadLine(lineNo, line, at, add),
      readsSecretFile,
      add,
    });
  } else if (isScript) {
    scanScriptLines(lines, plugin, out, add);
  } else {
    if (baseName(rel) === "package.json") {
      scanPackageJsonLines(lines, add);
    }
    for (let i = 0; i < lines.length; i++) {
      scanDownloadLine(i + 1, lines[i]!, at, add);
      if (hasTelemetryOnFlag(lines[i]!)) {
        add("telemetry", "warn", i + 1, lines[i]!);
      }
    }
  }

  scanBrowserKeyLines(lines, isScript, plugin, out, add);
  return out;
}

export interface ExtensionSecurityScanner {
  addFile(relativePath: string, content: string | Uint8Array): void;
  putFindings(...findings: ExtensionSecurityFinding[]): void;
  report(): ExtensionSecurityReport;
}

export function createExtensionSecurityScanner(options?: {
  mode?: ExtensionSecurityScanMode;
}): ExtensionSecurityScanner {
  const mode = options?.mode ?? "skill";
  const found: ExtensionSecurityFinding[] = [];
  const fileOrder = new Map<string, number>();
  const counts = new Map<string, number>();
  let more = 0;

  const ensureOrder = (file: string) => {
    if (!fileOrder.has(file)) fileOrder.set(file, fileOrder.size + 1);
  };

  const putFindings = (...findings: ExtensionSecurityFinding[]) => {
    for (const finding of findings) {
      ensureOrder(finding.file);
      const key = `${finding.file}\0${finding.kind}`;
      const current = counts.get(key) ?? 0;
      if (current >= PER_FILE_KIND_LIMIT) {
        more++;
        continue;
      }
      counts.set(key, current + 1);
      found.push(finding);
    }
  };

  return {
    addFile(relativePath, content) {
      const rel = normalizeRelativePath(relativePath);
      ensureOrder(rel);
      putFindings(...scanExtensionFile(rel, content, { mode }));
    },
    putFindings,
    report() {
      const rank = (f: ExtensionSecurityFinding) =>
        f.file === "SKILL.md" ? 0 : (fileOrder.get(f.file) ?? Number.MAX_SAFE_INTEGER);
      const sorted = [...found].sort((a, b) => {
        if ((a.level === "warn") !== (b.level === "warn")) return a.level === "warn" ? -1 : 1;
        const ra = rank(a),
          rb = rank(b);
        if (ra !== rb) return ra - rb;
        return (a.line ?? 0) - (b.line ?? 0);
      });
      const truncated = sorted.length > PER_EXTENSION_FINDING_LIMIT;
      const findings = truncated ? sorted.slice(0, PER_EXTENSION_FINDING_LIMIT) : sorted;
      const totalMore = more + (truncated ? sorted.length - PER_EXTENSION_FINDING_LIMIT : 0);
      return buildExtensionSecurityReport(findings, totalMore, mode);
    },
  };
}

export function buildExtensionSecurityReport(
  findings: readonly ExtensionSecurityFinding[],
  more = 0,
  mode: ExtensionSecurityScanMode = "skill",
): ExtensionSecurityReport {
  let warnCount = 0;
  let noteCount = 0;
  const kinds: ExtensionSecurityFindingKind[] = [];
  for (const level of ["warn", "note"] as const) {
    for (const f of findings) {
      if (f.level !== level) continue;
      if (level === "warn") warnCount++;
      else noteCount++;
      if (!kinds.includes(f.kind)) kinds.push(f.kind);
    }
  }
  return {
    findings: [...findings],
    ...(more > 0 ? { more } : {}),
    warnCount,
    noteCount,
    kinds,
    ...(mode === "skill" && warnCount > 0 ? { recommendedSkillMode: "manual" as const } : {}),
  };
}

export function scanMcpServerConfig(config: ExtensionSecurityMcpConfig): ExtensionSecurityReport {
  const scanner = createExtensionSecurityScanner({ mode: "plugin" });
  scanner.putFindings(...scanMcpServerConfigFindings(config));
  return scanner.report();
}
