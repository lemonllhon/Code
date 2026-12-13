import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import {
  isProductionSource,
  listInventorySources,
  runInventoryGateCli,
  stringFingerprint,
  syntaxFingerprint,
  verifyInventory,
} from "./baseline-inventory.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");

function assertsUnknown(typeNode) {
  if (ts.isParenthesizedTypeNode(typeNode)) return assertsUnknown(typeNode.type);
  return (
    typeNode.kind === ts.SyntaxKind.UnknownKeyword ||
    (ts.isUnionTypeNode(typeNode) && typeNode.types.some(assertsUnknown))
  );
}

function isBrowserSurfaceFile(file) {
  return file.startsWith("packages/ui/src/") || file.startsWith("packages/web/src/");
}

function isDirectCryptoRandomUuidCall(node) {
  if (!ts.isCallExpression(node)) return false;
  // Optional call `crypto.randomUUID?.()` is safely guarded for plain-HTTP LAN/mobile contexts.
  if (node.questionDotToken) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "randomUUID") return false;
  if (callee.questionDotToken) return false;
  if (ts.isIdentifier(callee.expression) && callee.expression.text === "crypto") return true;
  if (
    ts.isPropertyAccessExpression(callee.expression) &&
    callee.expression.name.text === "crypto" &&
    ts.isIdentifier(callee.expression.expression) &&
    (callee.expression.expression.text === "globalThis" ||
      callee.expression.expression.text === "window")
  ) {
    return true;
  }
  return false;
}

export function findTypeAndBrowserSafetyFindings(file, text) {
  const normalized = file.replaceAll("\\", "/");
  const source = ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, true);
  const findings = [];
  const checkRandomUuid = isBrowserSurfaceFile(normalized);

  const visit = (node) => {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      if (assertsUnknown(node.type)) {
        findings.push({
          file: normalized,
          fingerprint: stringFingerprint("unknown-cast", syntaxFingerprint(node, source)),
          kind: "unknown-cast",
          line: source.getLineAndCharacterOfPosition(node.type.getStart(source)).line + 1,
        });
      }
    } else if (checkRandomUuid && isDirectCryptoRandomUuidCall(node)) {
      findings.push({
        file: normalized,
        fingerprint: stringFingerprint("unguarded-random-uuid", syntaxFingerprint(node, source)),
        kind: "unguarded-random-uuid",
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

export const noUnknownCastsGate = {
  baselinePath: "scripts/verify/no-unknown-casts.baseline.json",
  describe: (finding) => `${finding.file}:${finding.line} (${finding.kind})`,
  name: "verify-no-unknown-casts",
  rejection:
    "new `as unknown` double-casts and unguarded `crypto.randomUUID()` calls in UI/Web (throws on plain-HTTP mobile LAN origins; use optional chaining + fallback) are forbidden.",
  scan: (root) =>
    listInventorySources(root, "verify-no-unknown-casts", isProductionSource).flatMap((file) =>
      findTypeAndBrowserSafetyFindings(file, readFileSync(resolve(root, file), "utf8")),
    ),
  scriptPath: "scripts/verify/verify-no-unknown-casts.mjs",
  success: (count) =>
    `verify-no-unknown-casts: OK (0 new unknown casts or unguarded UI randomUUID calls; ${count} baselined).`,
};

export function verifyNoUnknownCasts(root = repoRoot, options = {}) {
  return verifyInventory(noUnknownCastsGate, root, options);
}

if (import.meta.filename === resolve(process.argv[1] ?? "")) {
  runInventoryGateCli(noUnknownCastsGate, repoRoot);
}
