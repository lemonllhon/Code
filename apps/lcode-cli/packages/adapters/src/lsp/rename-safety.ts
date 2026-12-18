import { extname, resolve } from "node:path";
import type * as Ts from "typescript";
import { LspError } from "./documents.js";
import { hardKeywordsForExt, TS_DECLARATION_CONFLICT_CODES } from "./rename-keywords.js";
import { verifyPythonRename } from "./rename-python.js";
import type { ExtraPythonSource } from "./rename-python-calls.js";
import {
  assertValidObjectPropertyName,
  requiresWorkspaceCompleteness,
  verifyClassAndInterfaceHierarchy,
} from "./rename-ts-hierarchy.js";
import {
  createBoundedProgram,
  discoverWorkspaceProjectFiles,
  isScriptPath,
  loadTypeScriptRuntime,
  mapAfterOffsetToBefore,
  type RenamedFileSnapshot,
  type RenamedSpan,
} from "./rename-ts-host.js";
import {
  collectRenameNameNodes,
  assertValidTypeDeclarationName,
  isSpanInsideCommentOrLiteral,
  matchesRenameSpan,
  resolveMemberNameSymbol,
  resolveRenamedOccurrenceSymbols,
  resolveTargetSymbol,
  type RenameNameNode,
} from "./rename-ts-members.js";
import { verifyStructuralMemberRename } from "./rename-ts-structural.js";
import { buildVueRenameEntry } from "./rename-vue.js";

export type { RenamedFileSnapshot, RenamedSpan };

function rejectUnsafeRename(reason: string): never {
  throw new LspError("unsupported_operation", reason);
}

function verifyTypeScriptRename(
  runtime: { ts: typeof Ts; libDir?: string },
  workspaceRoot: string,
  newName: string,
  files: readonly RenamedFileSnapshot[],
) {
  const { ts, libDir } = runtime;
  const beforeOverlays = new Map<string, string>();
  const afterOverlays = new Map<string, string>();
  const entries: Array<{
    virtualPath: string;
    spans: readonly RenamedSpan[];
    allSpans: readonly RenamedSpan[];
    mapAfterToBeforeVirtual: (afterStart: number, afterEnd: number) => number;
  }> = [];
  let mayNeedWorkspaceProject = files.length > 1;

  for (const item of files) {
    if (!isScriptPath(item.filePath)) continue;
    if (
      /\b(?:class|interface|type|export|extends|implements|declare)\b/u.test(item.before) ||
      !/\b(?:import|export)\b/u.test(item.before)
    ) {
      mayNeedWorkspaceProject = true;
    }
    if (/\.vue$/iu.test(item.filePath)) {
      const vueEntry = buildVueRenameEntry({ item, newName, reject: rejectUnsafeRename });
      beforeOverlays.set(vueEntry.virtualPath, vueEntry.beforeText);
      afterOverlays.set(vueEntry.virtualPath, vueEntry.afterText);
      entries.push({
        virtualPath: vueEntry.virtualPath,
        spans: vueEntry.spans,
        allSpans: vueEntry.allSpans,
        mapAfterToBeforeVirtual: vueEntry.mapAfterToBeforeVirtual,
      });
    } else {
      const virtualPath = resolve(item.filePath);
      beforeOverlays.set(virtualPath, item.before);
      afterOverlays.set(virtualPath, item.after);
      entries.push({
        virtualPath,
        spans: item.spans,
        allSpans: item.spans,
        mapAfterToBeforeVirtual: (afterStart) => mapAfterOffsetToBefore(afterStart, item.spans),
      });
    }
  }
  if (!entries.length) return;

  const entryPaths = entries.map((entry) => entry.virtualPath);
  const editedSourcePaths = files.map((file) => resolve(file.filePath));
  const discovery = mayNeedWorkspaceProject
    ? discoverWorkspaceProjectFiles(ts, workspaceRoot, entryPaths, editedSourcePaths)
    : undefined;
  const rootNames = discovery ? discovery.rootNames : entryPaths;
  const programConfig = { compilerOptions: discovery?.compilerOptions, libDir };
  const beforeBuild = createBoundedProgram(
    ts,
    workspaceRoot,
    beforeOverlays,
    rootNames,
    programConfig,
  );
  const afterBuild = createBoundedProgram(
    ts,
    workspaceRoot,
    afterOverlays,
    rootNames,
    programConfig,
  );
  const beforeProgram = beforeBuild.program;
  const afterProgram = afterBuild.program;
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
    mapAfterToBeforeVirtual: (afterStart: number, afterEnd: number) => number;
    afterIdents: RenameNameNode[];
    beforeIdentByStart: Map<number, RenameNameNode>;
  }> = [];

  for (const entry of entries) {
    const beforeSf = beforeProgram.getSourceFile(entry.virtualPath);
    const afterSf = afterProgram.getSourceFile(entry.virtualPath);
    if (!beforeSf || !afterSf) {
      rejectUnsafeRename(
        `Rename to "${newName}" could not resolve compiled AST for ${entry.virtualPath}.`,
      );
    }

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
      diags.filter((d) => TS_DECLARATION_CONFLICT_CODES.has(d.code)).length;
    if (
      countConflicts(afterProgram.getSemanticDiagnostics(afterSf)) >
      countConflicts(beforeProgram.getSemanticDiagnostics(beforeSf))
    ) {
      rejectUnsafeRename(`Rename to "${newName}" conflicts with an existing declaration in scope.`);
    }

    const beforeIdents = collectRenameNameNodes(ts, beforeSf);
    const afterIdents = collectRenameNameNodes(ts, afterSf);
    const beforeIdentByStart = new Map<number, RenameNameNode>();
    for (const id of beforeIdents) beforeIdentByStart.set(id.getStart(beforeSf), id);

    for (const span of entry.spans) {
      const beforeNode = beforeIdents.find((id) =>
        matchesRenameSpan(ts, beforeSf, id, span.beforeStart, span.beforeEnd),
      );
      const afterNode = afterIdents.find(
        (id) =>
          matchesRenameSpan(ts, afterSf, id, span.afterStart, span.afterEnd) && id.text === newName,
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
      assertValidObjectPropertyName(ts, beforeNode, symBefore, newName, rejectUnsafeRename);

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
      mapAfterToBeforeVirtual: entry.mapAfterToBeforeVirtual,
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
    if (files.length > 1 || requiresWorkspaceCompleteness(ts, renamedBeforeSymbols)) {
      const checkedDiscovery =
        discovery ??
        discoverWorkspaceProjectFiles(ts, workspaceRoot, entryPaths, editedSourcePaths);
      if (!checkedDiscovery.complete) {
        rejectUnsafeRename(
          checkedDiscovery.incompleteReason ??
            `Workspace rename verification for "${newName}" is incomplete.`,
        );
      }
      if (beforeBuild.incomplete || afterBuild.incomplete) {
        rejectUnsafeRename(
          beforeBuild.incompleteReason ??
            afterBuild.incompleteReason ??
            `Workspace disk read limit reached while verifying rename to "${newName}".`,
        );
      }
    }
    verifyClassAndInterfaceHierarchy(
      ts,
      checkerBefore,
      beforeProgram,
      newName,
      renamedBeforeSymbols,
      beforeBuild.libLoaded && afterBuild.libLoaded,
      rejectUnsafeRename,
    );
    const spansByVirtualPath = new Map<string, readonly RenamedSpan[]>();
    for (const unit of fileUnits) spansByVirtualPath.set(unit.beforeSf.fileName, unit.spans);
    verifyStructuralMemberRename({
      ts,
      beforeProgram,
      afterProgram,
      checkerBefore,
      checkerAfter,
      newName,
      renamedBeforeSymbols,
      renamedAfterSymbols,
      spansByVirtualPath,
      reject: rejectUnsafeRename,
    });
  }

  if (!renamedAfterSymbols.size) return;

  for (const unit of fileUnits) {
    for (const afterIdent of unit.afterIdents) {
      if (afterIdent.text !== newName) continue;
      const start = afterIdent.getStart(unit.afterSf);
      const end = afterIdent.getEnd();
      if (
        unit.spans.some((s) =>
          matchesRenameSpan(ts, unit.afterSf, afterIdent, s.afterStart, s.afterEnd),
        )
      )
        continue;

      const beforeStart = unit.mapAfterToBeforeVirtual(start, end);
      const beforeIdent = beforeStart >= 0 ? unit.beforeIdentByStart.get(beforeStart) : undefined;

      const afterCandidates = [
        resolveMemberNameSymbol(ts, checkerAfter, afterIdent),
        ...(ts.isIdentifier(afterIdent) && ts.isShorthandPropertyAssignment(afterIdent.parent)
          ? [checkerAfter.getShorthandAssignmentValueSymbol(afterIdent.parent)]
          : []),
      ].filter((s): s is Ts.Symbol => Boolean(s));

      const beforeCandidates = beforeIdent
        ? [
            resolveMemberNameSymbol(ts, checkerBefore, beforeIdent),
            ...(ts.isIdentifier(beforeIdent) && ts.isShorthandPropertyAssignment(beforeIdent.parent)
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
  extraPython?: {
    files: readonly ExtraPythonSource[];
    complete: boolean;
    incompleteReason?: string;
  };
}): void {
  const { workspaceRoot, anchorFilePath, newName, files, typescriptPath, extraPython } = params;
  for (const candidatePath of [anchorFilePath, ...files.map((f) => f.filePath)]) {
    const keywords = hardKeywordsForExt(extname(candidatePath).toLowerCase());
    if (keywords?.has(newName)) {
      rejectUnsafeRename(`Cannot rename symbol to reserved keyword "${newName}".`);
    }
  }
  if (files.some((file) => /\.pyi?$/iu.test(file.filePath))) {
    verifyPythonRename(workspaceRoot, newName, files, rejectUnsafeRename, extraPython);
  }
  if (files.some((file) => isScriptPath(file.filePath))) {
    const runtime = loadTypeScriptRuntime(typescriptPath);
    if (!runtime) {
      rejectUnsafeRename(
        "TypeScript compiler runtime is unavailable for script rename verification.",
      );
    }
    verifyTypeScriptRename(runtime, workspaceRoot, newName, files);
  }
}
