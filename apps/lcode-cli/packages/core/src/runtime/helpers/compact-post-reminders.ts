import { ESTIMATED_TOKEN_CHAR_DIVISOR } from "@lcode/shared";
import type { ReadFileStateEntry, ReadFileStateMap } from "../deps.js";
import {
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { addReadLineNumbers } from "../../tool/read-file-state.js";
import { normalizeToolPathForComparison } from "../../tool/path-normalization.js";

const NUMBERED_LINE = /^(\d+)\t(.*)$/u;

interface ReadRange {
  startLine: number;
  lines: string[];
}

export function buildPostCompactReadStateReminderEntries(input: {
  maxFileApproxTokens?: number;
  maxFiles?: number;
  maxTotalApproxTokens?: number;
  preservedEntries?: readonly RuntimeMessageEntry[];
  readFileState?: ReadFileStateMap;
  workspaceKey?: string;
  members?: { workspaceKey: string; memberId: string; reads: ReadFileStateMap }[];
}): RuntimeMessageEntry[] {
  if (!input.readFileState?.size && !input.members?.some((member) => member.reads.size)) return [];

  const maxFiles = input.maxFiles ?? 5;
  const maxFileApproxTokens = input.maxFileApproxTokens ?? 5_000;
  const maxTotalApproxTokens = input.maxTotalApproxTokens ?? 50_000;
  const selected: RuntimeMessageEntry[] = [];
  let totalApproxTokens = 0;
  const scopes = [
    { workspaceKey: input.workspaceKey, reads: input.readFileState, memberId: undefined },
    ...(input.members ?? []),
  ];
  const candidates = scopes
    .flatMap((scope) => Array.from(scope.reads?.values() ?? [], (entry) => ({ entry, scope })))
    .sort((a, b) => b.entry.readAt.getTime() - a.entry.readAt.getTime());
  const groups = new Map<
    string,
    { scope: (typeof scopes)[number]; path: string; group: ReadFileStateEntry[] }
  >();
  for (const { scope, entry } of candidates) {
    const path = normalizeToolPathForComparison(entry.path);
    const key = JSON.stringify([scope.workspaceKey, path]);
    const existing = groups.get(key);
    if (!existing) groups.set(key, { scope, path, group: [entry] });
    else if (entry.revisionId && existing.group[0]!.revisionId === entry.revisionId)
      existing.group.push(entry);
  }
  const coverageByScope = new Map<
    string | undefined,
    ReturnType<typeof collectVisibleReadRanges>
  >();
  for (const { scope, path, group } of groups.values()) {
    if (selected.length >= maxFiles || totalApproxTokens >= maxTotalApproxTokens) break;
    const first = group[0]!;
    if (first.path.replaceAll("\\", "/").includes("/.git/")) continue;
    const allowance = Math.min(maxFileApproxTokens, maxTotalApproxTokens - totalApproxTokens);
    let preserved = coverageByScope.get(scope.workspaceKey);
    if (!preserved) {
      preserved = collectVisibleReadRanges(
        input.preservedEntries ?? [],
        scope.workspaceKey,
        !scope.memberId,
      );
      coverageByScope.set(scope.workspaceKey, preserved);
    }
    // 两个成员可有完全相同的绝对路径。引用保留可用于下一次 Read 的成员选择器。
    const displayPath = scope.memberId
      ? first.path + " (projectMemberId=" + JSON.stringify(scope.memberId) + ")"
      : first.path;
    const paragraphs: string[] = [];
    const referenced: ReadRange[] = [];
    let bodyTokens = 0;
    // 名额按路径分配。一个文件的多个大范围共用一条引用，其余文件仍可补回正文。
    for (const entry of group) {
      if (
        entry.needsContentReplay ||
        !entry.content ||
        (entry.sourceTool && entry.sourceTool !== "Read")
      )
        continue;
      const missing = uncoveredReadRanges(entry, preserved);
      if (!missing.length) continue;
      const body = missing
        .map((range) => formatReadStateProjection(displayPath, range))
        .join("\n\n");
      const cost = estimateReminderTokens(body);
      if (bodyTokens + cost > allowance) {
        referenced.push(...missing);
        continue;
      }
      paragraphs.push(body);
      bodyTokens += cost;
      if (entry.revisionId) addVisibleReadRanges(preserved, path, entry.revisionId, missing);
    }
    if (referenced.length) {
      const reference = formatCompactFileReference(displayPath, referenced);
      if (bodyTokens + estimateReminderTokens(reference) <= allowance) paragraphs.push(reference);
    }
    if (!paragraphs.length) continue;
    const body = paragraphs.join("\n\n");
    totalApproxTokens += estimateReminderTokens(body);
    selected.push(systemReminderAttachmentEntry("resume_referenced_session_context", body));
  }

  return selected;
}

/** The same version can remain editable while its model-visible text needs to be read again. */
export function markFoldedReadRangesForReplay(
  readFileState: ReadFileStateMap,
  previousEntries: readonly RuntimeMessageEntry[],
  foldedEntries: readonly RuntimeMessageEntry[],
  clearedToolCallIds: { has(id: string): boolean },
  workspaceKey?: string,
  includeLegacy = true,
): void {
  if (!readFileState.size) return;
  const affected = new Set<string>();
  for (const entry of previousEntries) {
    if (entry.kind === "attachment" || !entry.readFile) continue;
    if (!matchesReadScope(entry.readFile.workspaceKey, workspaceKey, includeLegacy)) continue;
    if (entry.message.toolCallId && clearedToolCallIds.has(entry.message.toolCallId)) {
      affected.add(coverageKey(entry.readFile.path, entry.readFile.revisionId));
    }
  }
  let visible: ReturnType<typeof collectVisibleReadRanges> | undefined;
  for (const [key, entry] of readFileState) {
    const lostOrigin = entry.contentToolCallId && clearedToolCallIds.has(entry.contentToolCallId);
    if (
      entry.needsContentReplay ||
      (!lostOrigin &&
        !(entry.revisionId && affected.has(coverageKey(entry.path, entry.revisionId))))
    )
      continue;
    // 折叠前后内容可见性变了，沿用已读版本只用于校验，显式 Read 需要重新给出正文。
    visible ??= collectVisibleReadRanges(foldedEntries, workspaceKey, includeLegacy);
    if (!entry.content || uncoveredReadRanges(entry, visible).length > 0) {
      readFileState.set(key, { ...entry, needsContentReplay: true });
    }
  }
}

function matchesReadScope(
  source: string | undefined,
  scope: string | undefined,
  includeLegacy: boolean,
): boolean {
  return scope === undefined || source === scope || (source === undefined && includeLegacy);
}

function collectVisibleReadRanges(
  entries: readonly RuntimeMessageEntry[],
  workspaceKey?: string,
  includeLegacy = true,
): Map<string, ReadRange[]> {
  const ranges = new Map<string, ReadRange[]>();
  const readCalls = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "attachment") continue;
    const message = entry.message;
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) if (call.name === "Read") readCalls.add(call.id);
    }
    if (
      message.role !== "tool" ||
      message.toolName !== "Read" ||
      message.isError ||
      !message.toolCallId ||
      !readCalls.has(message.toolCallId) ||
      !entry.readFile ||
      !matchesReadScope(entry.readFile.workspaceKey, workspaceKey, includeLegacy) ||
      typeof message.content !== "string"
    ) {
      continue;
    }

    const { path, revisionId, startLine, lineCount } = entry.readFile;
    // 同一路径的调用或归档占位符不代表正文仍在尾部。仅采纳可见、连续的带行号结果。
    const lines = message.content.split("\n");
    const start = lines.findIndex((line) => NUMBERED_LINE.exec(line)?.[1] === String(startLine));
    if (start < 0) continue;
    const visible = [];
    for (let i = 0; i < lineCount; i++) {
      const match = NUMBERED_LINE.exec(lines[start + i] ?? "");
      if (!match || Number(match[1]) !== startLine + i) break;
      visible.push(match[2]!);
    }
    if (visible.length)
      addVisibleReadRanges(ranges, path, revisionId, [
        { startLine: physicalLine(startLine), lines: visible },
      ]);
  }
  return ranges;
}

function addVisibleReadRanges(
  coverage: Map<string, ReadRange[]>,
  path: string,
  revisionId: string,
  ranges: ReadRange[],
): void {
  const key = coverageKey(path, revisionId);
  const existing = coverage.get(key);
  if (existing) existing.push(...ranges);
  else coverage.set(key, ranges);
}

function uncoveredReadRanges(
  entry: ReadFileStateEntry,
  coverage: ReadonlyMap<string, ReadRange[]>,
): ReadRange[] {
  const lines = entry.content.split(/\r?\n/u);
  const startLine = physicalLine(entry.offset);
  const ranges = entry.revisionId
    ? coverage.get(coverageKey(entry.path, entry.revisionId))
    : undefined;
  if (!ranges?.length) return [{ startLine, lines }];

  const covered = new Uint8Array(lines.length);
  for (const range of ranges) {
    const first = Math.max(startLine, range.startLine);
    const end = Math.min(startLine + lines.length, range.startLine + range.lines.length);
    for (let line = first; line < end; line++) {
      if (range.lines[line - range.startLine] === lines[line - startLine])
        covered[line - startLine] = 1;
    }
  }

  const missing: ReadRange[] = [];
  let current: ReadRange | undefined;
  for (const [index, line] of lines.entries()) {
    if (covered[index]) {
      current = undefined;
      continue;
    }
    if (!current) {
      current = { startLine: startLine + index, lines: [] };
      missing.push(current);
    }
    current.lines.push(line);
  }
  return missing;
}

function coverageKey(path: string, revisionId: string): string {
  return JSON.stringify([normalizeToolPathForComparison(path), revisionId]);
}

function physicalLine(offset: number | undefined): number {
  // Read offset=0 与 offset=1 都从第一行读取，只有模型可见的编号不同。
  return Math.max(1, offset ?? 1);
}

function formatCompactFileReference(path: string, ranges: ReadRange[]): string {
  const merged: { start: number; end: number }[] = [];
  for (const range of [...ranges].sort((a, b) => a.startLine - b.startLine)) {
    const end = range.startLine + range.lines.length - 1;
    const last = merged.at(-1);
    if (last && range.startLine <= last.end + 1) last.end = Math.max(last.end, end);
    else merged.push({ start: range.startLine, end });
  }
  const lines = merged
    .map(({ start, end }) => (start === end ? String(start) : `${start}–${end}`))
    .join(", ");
  return `Previously read ${path} around lines ${lines}. Use Read for the needed current range.`;
}

function estimateReminderTokens(content: string): number {
  return Math.ceil((content.length + 2) / ESTIMATED_TOKEN_CHAR_DIVISOR);
}

function formatReadStateProjection(path: string, range: ReadRange): string {
  const { startLine, lines } = range;
  return [
    `Previously read ${path}, lines ${startLine}–${startLine + lines.length - 1}:`,
    addReadLineNumbers({ content: lines.join("\n"), startLine }),
  ].join("\n");
}
