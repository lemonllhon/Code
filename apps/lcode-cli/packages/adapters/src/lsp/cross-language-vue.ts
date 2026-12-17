import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import {
  detectWorkspaceVuePresence,
  extractDefinitionUriKeys,
  inspectTargetScriptSymbol,
  isCrossLanguageVueScriptOp,
  normalizeUriKey,
  selectRelevantImports,
  stripBlockedRenamePreview,
  VUE_SCAN_SKIP_DIRS,
} from "./cross-language-vue-scope.js";
import { readSource } from "./documents.js";
import { getScriptImportIndex, offsetToUtf16Position } from "./link-imports.js";
import type { OpenedDocumentSession, OpenedSource } from "./query-document.js";

export {
  detectWorkspaceVuePresence,
  isCrossLanguageVueScriptOp,
  SCRIPT_LANGUAGE_IDS,
  stripBlockedRenamePreview,
} from "./cross-language-vue-scope.js";

const MAX_VUE_SCAN_DIRS = 2048;
const MAX_VUE_SCAN_ENTRIES = 65536;
const MAX_VUE_SCAN_FILES = 4096;
const MAX_VUE_SCAN_BYTES = 32 * 1024 * 1024;
const MAX_VUE_CANDIDATES = 48;
const MAX_OPEN_CANDIDATES = 24;

export interface VueImportCandidate {
  filePath: string;
  relPath: string;
  uri: string;
  text: string;
  importPositions: Array<{ line: number; character: number }>;
  typeOnlyAll: boolean;
}

export interface VueCrossLanguageContext {
  active: boolean;
  vuePresence?: "present" | "truncated";
  candidates: VueImportCandidate[];
  truncated: boolean;
  symbolName?: string;
}

async function discoverVueImportCandidates(params: {
  workspaceRoot: string;
  symbolName?: string;
  targetModuleKeys: readonly string[];
  signal: AbortSignal;
  typescriptPath?: string;
}): Promise<{ candidates: VueImportCandidate[]; truncated: boolean }> {
  const { workspaceRoot, symbolName, targetModuleKeys, signal, typescriptPath } = params;
  const dirs = [workspaceRoot];
  const budget = { remainingBytes: MAX_VUE_SCAN_BYTES };
  const candidates: VueImportCandidate[] = [];
  let entries = 0;
  let files = 0;
  let truncated = false;
  const needles = [
    ...(symbolName ? [symbolName] : []),
    ...targetModuleKeys.filter((k) => k && k !== symbolName),
  ];

  outer: for (let i = 0; i < dirs.length; i++) {
    signal.throwIfAborted();
    let items;
    try {
      items = await readdir(dirs[i]!, { withFileTypes: true });
    } catch (readDirError) {
      // 跳过无权限目录并记为不完整，保证跨语言覆盖判断失败闭合。
      void readDirError;
      truncated = true;
      continue;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of items) {
      if (++entries > MAX_VUE_SCAN_ENTRIES) {
        truncated = true;
        break outer;
      }
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const filePath = join(dirs[i]!, entry.name);
      if (entry.isDirectory()) {
        if (!VUE_SCAN_SKIP_DIRS.has(entry.name)) {
          if (dirs.length < MAX_VUE_SCAN_DIRS) dirs.push(filePath);
          else truncated = true;
        }
        continue;
      }
      if (!entry.isFile() || !/\.vue$/iu.test(entry.name)) continue;
      if (++files > MAX_VUE_SCAN_FILES || budget.remainingBytes <= 0) {
        truncated = true;
        break outer;
      }
      let source;
      try {
        source = await readSource(
          { workspaceRoot, filePath, position: { line: 0, character: 0 } },
          signal,
          workspaceRoot,
          budget,
        );
      } catch (readError) {
        // 单文件超限或读取失败意味着无法排除该 .vue 调用方，须标记扫描不完整。
        void readError;
        signal.throwIfAborted();
        truncated = true;
        continue;
      }
      if (needles.length && !needles.some((needle) => source.text.includes(needle))) continue;
      const index = getScriptImportIndex(filePath, source.text, typescriptPath);
      if (!index) {
        truncated = true;
        continue;
      }
      const matched = selectRelevantImports(
        index.records,
        source.text,
        symbolName,
        targetModuleKeys,
      );
      if (!matched.length) continue;
      if (candidates.length >= MAX_VUE_CANDIDATES) {
        truncated = true;
        break outer;
      }
      const importPositions: Array<{ line: number; character: number }> = [];
      const seenPos = new Set<string>();
      for (const rec of matched) {
        if (rec.kind === "dynamic") continue;
        const pos = offsetToUtf16Position(index.lineStarts, rec.start);
        const key = `${pos.line}:${pos.character}`;
        if (!seenPos.has(key)) {
          seenPos.add(key);
          importPositions.push(pos);
        }
      }
      candidates.push({
        filePath,
        relPath: relative(workspaceRoot, filePath).replaceAll("\\", "/"),
        uri: source.uri,
        text: source.text,
        importPositions,
        typeOnlyAll: matched.every((rec) => Boolean(rec.typeOnly)),
      });
    }
  }
  return { candidates, truncated };
}

/**
 * 根因：TS/JS 文件的引用、影响面与重命名此前仅在独立 TS 服务上执行，无法感知工作区内的 .vue 组件，也未校验跨语言覆盖完整性。
 * 修复依据：当 TS/JS 目标符号可能跨模块导出且工作区存在 .vue 文件时，先按 AST 索引发现并打开候选 .vue 组件进入统一语义会话，
 * 返回前再逐项核验未命中候选的定义归属，无法证明完整覆盖时降级为 partial + workspace_incomplete 并阻断重命名补丁。
 */
export async function prepareVueCrossLanguageSession(
  session: OpenedDocumentSession,
  request: LspQuery,
  source: OpenedSource,
  deadline: AbortSignal,
): Promise<VueCrossLanguageContext> {
  if (!isCrossLanguageVueScriptOp(request.filePath, request.operation)) {
    return { active: false, candidates: [], truncated: false };
  }
  const position = source.position ?? request.position;
  const inspected = inspectTargetScriptSymbol(
    request.filePath,
    source.text,
    position,
    session.server.typescriptPath,
  );
  if (inspected.strictlyLocal) {
    return { active: false, candidates: [], truncated: false };
  }
  const vuePresence = await detectWorkspaceVuePresence(session.root, deadline);
  if (vuePresence === "absent") {
    return { active: false, candidates: [], truncated: false };
  }
  if (vuePresence === "truncated") {
    return {
      active: true,
      vuePresence: "truncated",
      candidates: [],
      truncated: true,
      symbolName: inspected.symbolName,
    };
  }
  const discovery = await discoverVueImportCandidates({
    workspaceRoot: session.root,
    symbolName: inspected.symbolName,
    targetModuleKeys: inspected.targetModuleKeys,
    signal: deadline,
    typescriptPath: session.server.typescriptPath,
  });
  if (session.server.id === "vue") {
    let openedExtra = 0;
    for (const candidate of discovery.candidates) {
      if (session.opened.includes(candidate.uri)) continue;
      if (openedExtra >= MAX_OPEN_CANDIDATES) break;
      session.connection.notify("textDocument/didOpen", {
        textDocument: {
          uri: candidate.uri,
          languageId: "vue",
          version: session.version,
          text: candidate.text,
        },
      });
      session.opened.push(candidate.uri);
      openedExtra++;
    }
  }
  return {
    active: true,
    vuePresence: "present",
    candidates: discovery.candidates,
    truncated: discovery.truncated,
    symbolName: inspected.symbolName,
  };
}

export async function applyCrossLanguageVueCoverage(
  session: OpenedDocumentSession,
  request: LspQuery,
  context: VueCrossLanguageContext,
  result: LspResult,
  deadline: AbortSignal,
): Promise<LspResult> {
  if (!context.active) return result;
  if (request.operation === "previewRename" && result.status === "empty") return result;

  const coveredPaths = new Set<string>([
    ...(result.locations?.map((loc) => loc.file_path) ?? []),
    ...(result.preview?.files.map((file) => file.file_path) ?? []),
  ]);
  const unverifiedFiles: string[] = [];
  let blockReason: string | undefined;

  if (context.vuePresence === "truncated") {
    blockReason = "Cross-language Vue workspace scan exceeded budget.";
  } else if (session.server.id !== "vue") {
    for (const candidate of context.candidates) {
      if (!coveredPaths.has(candidate.relPath)) unverifiedFiles.push(candidate.relPath);
    }
    blockReason = unverifiedFiles.length
      ? `Vue language server unavailable; unverified Vue candidate(s): ${unverifiedFiles.slice(0, 8).join(", ")}`
      : "Vue language server unavailable in workspace containing .vue components.";
  } else {
    if (context.truncated) {
      blockReason = "Cross-language Vue candidate scan exceeded budget.";
    }
    const checkCandidates =
      request.operation === "previewRename" ||
      (!result.truncated && !(request.offset && request.offset > 0));
    const missing = checkCandidates
      ? context.candidates.filter(
          (candidate) =>
            !coveredPaths.has(candidate.relPath) &&
            !(request.operation === "incomingCalls" && candidate.typeOnlyAll),
        )
      : [];
    if (missing.length > 0) {
      const targetDefKeys = new Set<string>([normalizeUriKey(session.uri)]);
      try {
        const selfDef = await session.connection.request(
          "textDocument/definition",
          { textDocument: { uri: session.uri }, position: request.position },
          deadline,
        );
        for (const key of extractDefinitionUriKeys(selfDef)) targetDefKeys.add(key);
      } catch (defError) {
        // 锚点定义查询失败时保留锚点自身 URI 作为基线继续核验候选组件。
        void defError;
      }
      for (const candidate of missing) {
        if (candidate.importPositions.length === 0) {
          if (request.operation === "previewRename") unverifiedFiles.push(candidate.relPath);
          continue;
        }
        if (!session.opened.includes(candidate.uri)) {
          session.connection.notify("textDocument/didOpen", {
            textDocument: {
              uri: candidate.uri,
              languageId: "vue",
              version: session.version,
              text: candidate.text,
            },
          });
          session.opened.push(candidate.uri);
        }
        const candidateKey = normalizeUriKey(candidate.uri);
        let provenDisjoint = true;
        for (const pos of candidate.importPositions.slice(0, 4)) {
          let defKeys: string[] = [];
          try {
            const defRes = await session.connection.request(
              "textDocument/definition",
              { textDocument: { uri: candidate.uri }, position: pos },
              deadline,
            );
            defKeys = extractDefinitionUriKeys(defRes);
          } catch (candidateDefError) {
            // 候选导入定义解析异常时无法证明指向其他符号，按失败闭合标为未核验。
            void candidateDefError;
            defKeys = [];
          }
          // 根因：当路径别名无法解析时，tsserver 的 definition 会回退返回当前 .vue 的导入说明符自身而非外部模块。
          // 修复依据：仅当 definition 指向除目标文件和候选 .vue 自身之外的真实外部文件时，才视为已证明属于其他符号。
          if (
            defKeys.length === 0 ||
            defKeys.some((key) => targetDefKeys.has(key) || key === candidateKey)
          ) {
            provenDisjoint = false;
            break;
          }
        }
        if (!provenDisjoint) unverifiedFiles.push(candidate.relPath);
      }
    }
    if (unverifiedFiles.length > 0) {
      blockReason = `Unverified or missing cross-language Vue caller(s): ${unverifiedFiles.slice(0, 8).join(", ")}`;
    }
  }

  if (!blockReason) return result;
  const reasons = new Set(result.reasons);
  reasons.add("workspace_incomplete");
  const degraded: LspResult = { ...result, status: "partial", reasons: [...reasons] };
  return request.operation === "previewRename"
    ? stripBlockedRenamePreview(degraded, blockReason)
    : degraded;
}
