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

function hasReasonComment(clause, source) {
  const hasCommentAt = (position) =>
    (ts.getLeadingCommentRanges(source.text, position)?.length ?? 0) > 0 ||
    (ts.getTrailingCommentRanges(source.text, position)?.length ?? 0) > 0;
  const visit = (node) => {
    if (ts.isJSDoc(node)) return true;
    return ts.isToken(node) ? hasCommentAt(node.pos) : node.getChildren(source).some(visit);
  };
  return visit(clause) || (ts.getTrailingCommentRanges(source.text, clause.end)?.length ?? 0) > 0;
}

function collectBoundNames(name, names) {
  if (ts.isIdentifier(name)) {
    names.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) {
      collectBoundNames(element.name, names);
    }
  }
}

function getBindingNames(clause) {
  const declaration = clause.variableDeclaration;
  if (!declaration) return [];
  const names = [];
  collectBoundNames(declaration.name, names);
  return names;
}

function nonEmptyStatements(block) {
  return block.statements.filter((statement) => !ts.isEmptyStatement(statement));
}

export function findEmptyCatchesInSource(file, text) {
  const normalized = file.replaceAll("\\", "/");
  const source = ts.createSourceFile(normalized, text, ts.ScriptTarget.Latest, true);
  const findings = [];

  const visit = (node) => {
    if (ts.isCatchClause(node) && nonEmptyStatements(node.block).length === 0) {
      const names = getBindingNames(node);
      const defects = [];
      if (!names.some((name) => name !== "_")) defects.push("unnamed");
      if (!hasReasonComment(node, source)) defects.push("unexplained");
      if (
        !ts.isTryStatement(node.parent) ||
        nonEmptyStatements(node.parent.tryBlock).length !== 1
      ) {
        defects.push("wide-try");
      }
      if (defects.length > 0) {
        findings.push({
          defects,
          file: normalized,
          fingerprint: stringFingerprint(syntaxFingerprint(node, source), defects.join(",")),
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

export const emptyCatchGate = {
  baselinePath: "scripts/verify/empty-catch.baseline.json",
  describe: (finding) => `${finding.file}:${finding.line} (${finding.defects.join(", ")})`,
  name: "verify-empty-catch",
  rejection:
    "empty catch clauses must name the discarded error (not `_`), explain in a comment why ignoring it is safe, and wrap a single-statement `try` block.",
  scan: (root) =>
    listInventorySources(root, "verify-empty-catch", isProductionSource).flatMap((file) =>
      findEmptyCatchesInSource(file, readFileSync(resolve(root, file), "utf8")),
    ),
  scriptPath: "scripts/verify/verify-empty-catch.mjs",
  success: (count) =>
    `verify-empty-catch: OK (0 new silent catches; ${count} baselined legacy clauses).`,
};

export function verifyEmptyCatch(root = repoRoot, options = {}) {
  return verifyInventory(emptyCatchGate, root, options);
}

if (import.meta.filename === resolve(process.argv[1] ?? "")) {
  runInventoryGateCli(emptyCatchGate, repoRoot);
}
