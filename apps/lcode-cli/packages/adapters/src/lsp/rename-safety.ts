import { extname, resolve } from "node:path";
import type * as Ts from "typescript";
import { LspError } from "./documents.js";
import { verifyPythonRename } from "./rename-python.js";
import {
  createBoundedProgram,
  discoverWorkspaceClassFiles,
  isScriptPath,
  loadTypeScript,
  mapAfterOffsetToBefore,
  projectVueScript,
  type RenamedFileSnapshot,
  type RenamedSpan,
} from "./rename-ts-host.js";
import {
  assertValidTypeDeclarationName,
  isSpanInsideCommentOrLiteral,
  resolveRenamedOccurrenceSymbols,
  resolveTargetSymbol,
  verifyClassAndInterfaceHierarchy,
} from "./rename-ts-members.js";

export type { RenamedFileSnapshot, RenamedSpan };

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const PYTHON_HARD_KEYWORDS = words(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield",
);

const GO_KEYWORDS = words(
  "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
);

const RUST_KEYWORDS = words(
  "Self abstract as async await become box break const continue crate do dyn else enum extern false final fn for if impl in let loop macro match mod move mut override priv pub ref return self static struct super trait true try type typeof unsafe unsized use virtual where while yield",
);

const JAVA_KEYWORDS = words(
  "_ abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package private protected public return short static strictfp super switch synchronized this throw throws transient true try void volatile while",
);

const CPP_KEYWORDS = words(
  "alignas alignof auto bool break case catch char char8_t char16_t char32_t class co_await co_return co_yield const const_cast consteval constexpr constinit continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while",
);

const CSHARP_KEYWORDS = words(
  "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while",
);

const DART_KEYWORDS = words(
  "assert break case catch class const continue default do else enum extends false final finally for if in is new null rethrow return super switch this throw true try var void while with",
);

const DECLARATION_CONFLICT_CODES = new Set([
  1100, 1117, 1212, 1213, 1214, 1215, 2300, 2323, 2368, 2393, 2414, 2427, 2431, 2437, 2438, 2440,
  2451, 2457, 2484, 2567, 2687, 2693, 2699, 2717,
]);

function hardKeywordsForExt(ext: string): ReadonlySet<string> | undefined {
  if (ext === ".py" || ext === ".pyi") return PYTHON_HARD_KEYWORDS;
  if (ext === ".go") return GO_KEYWORDS;
  if (ext === ".rs") return RUST_KEYWORDS;
  if (ext === ".java") return JAVA_KEYWORDS;
  if (ext === ".cs") return CSHARP_KEYWORDS;
  if (ext === ".dart") return DART_KEYWORDS;
  if (/^\.(?:c|h|cc|cpp|cxx|hh|hpp|hxx)$/iu.test(ext)) return CPP_KEYWORDS;
  return undefined;
}

function rejectUnsafeRename(reason: string): never {
  throw new LspError("unsupported_operation", reason);
}

function collectIdentifiers(ts: typeof Ts, sf: Ts.SourceFile): Ts.Identifier[] {
  const out: Ts.Identifier[] = [];
  const visit = (node: Ts.Node) => {
    if (ts.isIdentifier(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

function verifyTypeScriptRename(
  ts: typeof Ts,
  workspaceRoot: string,
  newName: string,
  files: readonly RenamedFileSnapshot[],
) {
  const beforeOverlays = new Map<string, string>();
  const afterOverlays = new Map<string, string>();
  const entries: Array<{
    virtualPath: string;
    spans: readonly RenamedSpan[];
    allSpans: readonly RenamedSpan[];
  }> = [];
  let hasClassOrInterface = false;

  for (const item of files) {
    if (!isScriptPath(item.filePath)) continue;
    if (/\b(?:class|interface)\b/u.test(item.before)) hasClassOrInterface = true;
    if (/\.vue$/iu.test(item.filePath)) {
      const beforeVue = projectVueScript(item.before);
      const afterVue = projectVueScript(item.after);
      if (
        beforeVue.projected.length !== item.before.length ||
        afterVue.projected.length !== item.after.length
      ) {
        rejectUnsafeRename(`Rename to "${newName}" could not preserve Vue script UTF-16 offsets.`);
      }
      const suffix = beforeVue.jsx || afterVue.jsx ? ".__rename__.tsx" : ".__rename__.ts";
      const virtualPath = resolve(item.filePath + suffix);
      beforeOverlays.set(virtualPath, beforeVue.projected);
      afterOverlays.set(virtualPath, afterVue.projected);
      const scriptSpans = item.spans.filter((span) =>
        afterVue.ranges.some((r) => span.afterStart >= r.start && span.afterEnd <= r.end),
      );
      entries.push({ virtualPath, spans: scriptSpans, allSpans: item.spans });
    } else {
      const virtualPath = resolve(item.filePath);
      beforeOverlays.set(virtualPath, item.before);
      afterOverlays.set(virtualPath, item.after);
      entries.push({ virtualPath, spans: item.spans, allSpans: item.spans });
    }
  }
  if (!entries.length) return;

  const entryPaths = entries.map((entry) => entry.virtualPath);
  const rootNames = hasClassOrInterface
    ? discoverWorkspaceClassFiles(ts, workspaceRoot, entryPaths)
    : entryPaths;
  const beforeProgram = createBoundedProgram(ts, workspaceRoot, beforeOverlays, rootNames);
  const afterProgram = createBoundedProgram(ts, workspaceRoot, afterOverlays, rootNames);
  const checkerBefore = beforeProgram.getTypeChecker();
  const checkerAfter = afterProgram.getTypeChecker();

  const occurrences: Array<{
    symBefore?: Ts.Symbol;
    targetBefore?: Ts.Symbol;
    symAfter?: Ts.Symbol;
    targetAfter?: Ts.Symbol;
  }> = [];

  const fileUnits: Array<{
    beforeSf: Ts.SourceFile;
    afterSf: Ts.SourceFile;
    spans: readonly RenamedSpan[];
    allSpans: readonly RenamedSpan[];
    afterIdents: Ts.Identifier[];
    beforeIdentByStart: Map<number, Ts.Identifier>;
  }> = [];

  for (const entry of entries) {
    const beforeSf = beforeProgram.getSourceFile(entry.virtualPath);
    const afterSf = afterProgram.getSourceFile(entry.virtualPath);
    if (!beforeSf || !afterSf) continue;

    // 根因：tsserver 的 textDocument/rename 仅做标识符替换，不校验参数/变量位置上的 class、arguments 等保留字语法合法性。
    // 修复依据：在修改后的完整语法树上执行严格模式语法诊断预检，拒绝任何新增语法错误，同时放行 `{ class: 1 }` 等合法属性名重命名。
    const beforeSyntax = beforeProgram.getSyntacticDiagnostics(beforeSf);
    const afterSyntax = afterProgram.getSyntacticDiagnostics(afterSf);
    if (afterSyntax.length > beforeSyntax.length) {
      rejectUnsafeRename(`Rename to "${newName}" introduces syntax or reserved-word errors.`);
    }
    for (const diag of afterSyntax) {
      const start = diag.start ?? 0;
      const end = start + (diag.length ?? 0);
      if (
        entry.spans.some((s) => end >= s.afterStart - 2 && start <= s.afterEnd + 2) &&
        beforeSyntax.length === 0
      ) {
        rejectUnsafeRename(`Rename to "${newName}" introduces syntax or reserved-word errors.`);
      }
    }

    const countConflicts = (diags: readonly Ts.Diagnostic[]) =>
      diags.filter((d) => DECLARATION_CONFLICT_CODES.has(d.code)).length;
    if (
      countConflicts(afterProgram.getSemanticDiagnostics(afterSf)) >
      countConflicts(beforeProgram.getSemanticDiagnostics(beforeSf))
    ) {
      rejectUnsafeRename(`Rename to "${newName}" conflicts with an existing declaration in scope.`);
    }

    const beforeIdents = collectIdentifiers(ts, beforeSf);
    const afterIdents = collectIdentifiers(ts, afterSf);
    const beforeIdentByStart = new Map<number, Ts.Identifier>();
    for (const id of beforeIdents) beforeIdentByStart.set(id.getStart(beforeSf), id);

    for (const span of entry.spans) {
      const beforeNode = beforeIdents.find(
        (id) => id.getStart(beforeSf) >= span.beforeStart && id.getEnd() <= span.beforeEnd,
      );
      const afterNode = afterIdents.find(
        (id) =>
          id.getStart(afterSf) >= span.afterStart &&
          id.getEnd() <= span.afterEnd &&
          id.text === newName,
      );
      // 根因：此前遇到无法匹配为 Identifier 的脚本编辑位置（如 Vue 偏移错位或类型名退化为 `string` 关键字节点）直接 `continue` 静默跳过验证。
      // 修复依据：仅允许注释/字符串字面量内的辅助替换无标识符节点；任何代码区编辑若前后无法可靠匹配为合法 Identifier，一律失败闭合拒绝。
      if (!beforeNode || !afterNode) {
        if (!isSpanInsideCommentOrLiteral(ts, beforeSf, span.beforeStart, span.beforeEnd)) {
          rejectUnsafeRename(
            `Rename to "${newName}" produces a non-identifier or unverifiable AST node.`,
          );
        }
        continue;
      }

      const { symBefore, symAfter } = resolveRenamedOccurrenceSymbols(
        ts,
        checkerBefore,
        checkerAfter,
        beforeNode,
        afterNode,
      );
      assertValidTypeDeclarationName(ts, symBefore, beforeNode, newName, rejectUnsafeRename);

      if (symBefore) {
        if (!symAfter) {
          rejectUnsafeRename(`Rename to "${newName}" breaks an existing symbol binding.`);
        }
        if ((symBefore.declarations?.length ?? 0) !== (symAfter.declarations?.length ?? 0)) {
          rejectUnsafeRename(`Rename to "${newName}" merges distinct declarations.`);
        }
      }

      occurrences.push({
        symBefore,
        targetBefore: resolveTargetSymbol(ts, checkerBefore, symBefore),
        symAfter,
        targetAfter: resolveTargetSymbol(ts, checkerAfter, symAfter),
      });
    }

    fileUnits.push({
      beforeSf,
      afterSf,
      spans: entry.spans,
      allSpans: entry.allSpans,
      afterIdents,
      beforeIdentByStart,
    });
  }

  // 根因：外层变量重命名为内层闭包同名参数（如 user -> id）时类型检查仍可全部通过，但内层引用已被遮蔽而静默改变运行时行为。
  // 修复依据：要求所有编辑点在重命名前后的符号等价类保持一一对应，且任何未编辑的同名标识符不得在重命名后被新符号反向捕获。
  for (let i = 0; i < occurrences.length; i++) {
    const a = occurrences[i]!;
    if (!a.symBefore) continue;
    for (let j = i + 1; j < occurrences.length; j++) {
      const b = occurrences[j]!;
      if (!b.symBefore) continue;
      if ((a.symBefore === b.symBefore) !== (a.symAfter === b.symAfter)) {
        rejectUnsafeRename(`Rename to "${newName}" changes variable scope or shadows references.`);
      }
      if ((a.targetBefore === b.targetBefore) !== (a.targetAfter === b.targetAfter)) {
        rejectUnsafeRename(`Rename to "${newName}" changes cross-scope reference bindings.`);
      }
    }
  }

  const renamedBeforeSymbols = new Set(
    occurrences.map((o) => o.symBefore).filter((s): s is Ts.Symbol => Boolean(s)),
  );
  const renamedBeforeTargets = new Set(
    occurrences.map((o) => o.targetBefore).filter((s): s is Ts.Symbol => Boolean(s)),
  );
  const renamedAfterSymbols = new Set(
    occurrences.map((o) => o.symAfter).filter((s): s is Ts.Symbol => Boolean(s)),
  );
  const renamedAfterTargets = new Set(
    occurrences.map((o) => o.targetAfter).filter((s): s is Ts.Symbol => Boolean(s)),
  );

  if (renamedBeforeSymbols.size > 0) {
    verifyClassAndInterfaceHierarchy(
      ts,
      checkerBefore,
      beforeProgram,
      newName,
      renamedBeforeSymbols,
      rejectUnsafeRename,
    );
  }

  if (!renamedAfterSymbols.size) return;

  for (const unit of fileUnits) {
    for (const afterIdent of unit.afterIdents) {
      if (afterIdent.text !== newName) continue;
      const start = afterIdent.getStart(unit.afterSf);
      const end = afterIdent.getEnd();
      if (unit.spans.some((s) => start >= s.afterStart && end <= s.afterEnd)) continue;

      const beforeStart = mapAfterOffsetToBefore(start, unit.allSpans);
      const beforeIdent = beforeStart >= 0 ? unit.beforeIdentByStart.get(beforeStart) : undefined;

      const afterCandidates = [
        checkerAfter.getSymbolAtLocation(afterIdent),
        ...(ts.isShorthandPropertyAssignment(afterIdent.parent)
          ? [checkerAfter.getShorthandAssignmentValueSymbol(afterIdent.parent)]
          : []),
      ].filter((s): s is Ts.Symbol => Boolean(s));

      const beforeCandidates = beforeIdent
        ? [
            checkerBefore.getSymbolAtLocation(beforeIdent),
            ...(ts.isShorthandPropertyAssignment(beforeIdent.parent)
              ? [checkerBefore.getShorthandAssignmentValueSymbol(beforeIdent.parent)]
              : []),
          ].filter((s): s is Ts.Symbol => Boolean(s))
        : [];

      const afterHitsRenamed = afterCandidates.some(
        (sym) =>
          renamedAfterSymbols.has(sym) ||
          Boolean(
            resolveTargetSymbol(ts, checkerAfter, sym) &&
            renamedAfterTargets.has(resolveTargetSymbol(ts, checkerAfter, sym)!),
          ),
      );
      if (!afterHitsRenamed) continue;

      const beforeHitRenamed = beforeCandidates.some(
        (sym) =>
          renamedBeforeSymbols.has(sym) ||
          Boolean(
            resolveTargetSymbol(ts, checkerBefore, sym) &&
            renamedBeforeTargets.has(resolveTargetSymbol(ts, checkerBefore, sym)!),
          ),
      );
      if (!beforeHitRenamed) {
        rejectUnsafeRename(
          `Rename to "${newName}" captures or conflicts with an existing "${newName}" reference.`,
        );
      }
    }
  }
}

export function assertSafeRename(params: {
  workspaceRoot: string;
  anchorFilePath: string;
  newName: string;
  files: readonly RenamedFileSnapshot[];
  typescriptPath?: string;
}): void {
  const { workspaceRoot, anchorFilePath, newName, files, typescriptPath } = params;
  for (const candidatePath of [anchorFilePath, ...files.map((f) => f.filePath)]) {
    const keywords = hardKeywordsForExt(extname(candidatePath).toLowerCase());
    if (keywords?.has(newName)) {
      rejectUnsafeRename(`Cannot rename symbol to reserved keyword "${newName}".`);
    }
  }
  if (files.some((file) => /\.pyi?$/iu.test(file.filePath))) {
    verifyPythonRename(newName, files, rejectUnsafeRename);
  }
  if (files.some((file) => isScriptPath(file.filePath))) {
    const ts = loadTypeScript(typescriptPath);
    if (ts) {
      verifyTypeScriptRename(ts, workspaceRoot, newName, files);
    }
  }
}
