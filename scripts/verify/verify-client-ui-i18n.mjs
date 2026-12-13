import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import {
  isProductionSource,
  listInventorySources,
  runInventoryGateCli,
  stringFingerprint,
  verifyInventory,
} from "./baseline-inventory.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");

const COPY_ATTRIBUTES = new Set([
  "alt",
  "aria-description",
  "aria-label",
  "aria-valuetext",
  "cancelLabel",
  "closeLabel",
  "confirmLabel",
  "copyLabel",
  "description",
  "emptyLabel",
  "label",
  "placeholder",
  "title",
  "truncatedLabel",
]);
const COPY_ATTRIBUTE_SUFFIX =
  /(?:Aria|Copy|Description|Heading|Label|Message|Placeholder|Summary|Text|Title|Tooltip)$/u;

const IMMUTABLE_TOKENS = new Set([
  "B",
  "KB",
  "MB",
  "GB",
  "TB",
  "ms",
  "s",
  "px",
  "fps",
  "Esc",
  "Enter",
  "Tab",
  "Shift",
  "Ctrl",
  "Cmd",
  "Alt",
  "LCode",
  "Git",
  "SSH",
  "WSL",
  "Docker",
  "MCP",
  "LSP",
  "OAuth",
  "JSON",
  "YAML",
  "Markdown",
  "HTML",
  "PDF",
  "API",
  "URL",
  "ID",
  "UTF-8",
]);
const LOCALE_KEY_RE = /^[a-z][a-zA-Z0-9]*(?:[._-][a-zA-Z0-9]+)+$/u;
const TECHNICAL_LITERAL_RE =
  /^(?:https?:\/\/|file:\/\/|[./~\\]|[A-Z0-9_/-]+|\d+(?:\.\d+)?%?|#[0-9a-fA-F]{3,8})$/u;

function isUiComponentSource(file) {
  return (
    isProductionSource(file) &&
    file.endsWith(".tsx") &&
    (file.startsWith("packages/ui/src/") || file.startsWith("packages/web/src/")) &&
    !file.startsWith("packages/ui/src/components/ui/") &&
    !file.startsWith("packages/ui/src/features/conversation/markdown-elements/") &&
    !file.includes("/i18n/") &&
    !file.includes("/locales/") &&
    !file.endsWith("I18n.tsx")
  );
}

function isNaturalProductCopy(rawText) {
  const text = rawText.replace(/\s+/gu, " ").trim();
  if (!text || IMMUTABLE_TOKENS.has(text)) return false;
  if (LOCALE_KEY_RE.test(text) || TECHNICAL_LITERAL_RE.test(text)) return false;
  if (/[\u3400-\u9fff]/u.test(text)) return true;
  // Multi-word English UI phrase starting with an uppercase letter (excludes single technical identifiers).
  return /^[A-Z][a-z]+\s+[a-zA-Z]/u.test(text);
}

function isCopyAttributeName(name) {
  return (
    !name.endsWith("Id") &&
    !name.endsWith("Key") &&
    (COPY_ATTRIBUTES.has(name) || COPY_ATTRIBUTE_SUFFIX.test(name))
  );
}

export function findUiI18nFindingsInSource(file, sourceText) {
  const normalized = file.replaceAll("\\", "/");
  const source = ts.createSourceFile(
    normalized,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const findings = [];

  const record = (node, kind, rawText) => {
    const clean = rawText.replace(/\s+/gu, " ").trim();
    if (!isNaturalProductCopy(clean)) return;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    findings.push({
      file: normalized,
      fingerprint: stringFingerprint(kind, clean),
      kind,
      line,
      preview: clean.length <= 48 ? clean : `${clean.slice(0, 45)}...`,
    });
  };

  const visit = (node) => {
    if (ts.isJsxText(node)) {
      record(node, "jsx-text", node.getText(source));
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const attrName = node.name.getText(source);
      if (isCopyAttributeName(attrName)) {
        if (ts.isStringLiteral(node.initializer)) {
          record(node.initializer, `attr:${attrName}`, node.initializer.text);
        } else if (
          ts.isJsxExpression(node.initializer) &&
          node.initializer.expression &&
          (ts.isStringLiteral(node.initializer.expression) ||
            ts.isNoSubstitutionTemplateLiteral(node.initializer.expression))
        ) {
          record(node.initializer.expression, `attr:${attrName}`, node.initializer.expression.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

export const clientUiI18nGate = {
  baselinePath: "scripts/verify/client-ui-i18n.baseline.json",
  describe: (finding) => `${finding.file}:${finding.line} [${finding.kind}] "${finding.preview}"`,
  name: "verify-client-ui-i18n",
  rejection:
    "new hardcoded natural-language UI copy in JSX/attributes is forbidden; route product strings through i18n locale dictionaries.",
  scan: (root) =>
    listInventorySources(root, "verify-client-ui-i18n", isUiComponentSource).flatMap((file) =>
      findUiI18nFindingsInSource(file, readFileSync(resolve(root, file), "utf8")),
    ),
  scriptPath: "scripts/verify/verify-client-ui-i18n.mjs",
  success: (count) =>
    `verify-client-ui-i18n: OK (0 new hardcoded UI strings; ${count} baselined).`,
};

export function verifyClientUiI18n(root = repoRoot, options = {}) {
  return verifyInventory(clientUiI18nGate, root, options);
}

if (import.meta.filename === resolve(process.argv[1] ?? "")) {
  runInventoryGateCli(clientUiI18nGate, repoRoot);
}
