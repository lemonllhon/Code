export const MAX_PRIVACY_WORD_LIST_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_PRIVACY_WORD_LIST_ENTRIES = 200;

export interface MergedWordListResult {
  readonly text: string;
  readonly added: number;
  readonly total: number;
  readonly truncated: boolean;
}

function parseLines(raw: string): string[] {
  return raw
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.length <= 256);
}

/**
 * 合并导入的词表纯文本到现有草稿：
 * - 保留原有词条顺序与内容，绝不丢弃旧词；
 * - 去重（大小写敏感以保留精确词条），按策略上限 200 条截断并明确标记 `truncated`；
 * - 仅更新编辑态草稿，用户显式保存前绝不落盘（magpie 14139b5ae）。
 */
export function mergePrivacyWordListText(
  existingText: string,
  importedText: string,
  maxEntries = MAX_PRIVACY_WORD_LIST_ENTRIES,
): MergedWordListResult {
  const existing = parseLines(existingText);
  const incoming = parseLines(importedText);
  const seen = new Set<string>();
  const merged: string[] = [];
  let truncated = false;
  for (const word of existing) {
    if (seen.has(word)) continue;
    if (merged.length >= maxEntries) {
      truncated = true;
      break;
    }
    seen.add(word);
    merged.push(word);
  }
  let added = 0;
  for (const word of incoming) {
    if (seen.has(word)) continue;
    if (merged.length >= maxEntries) {
      truncated = true;
      continue;
    }
    seen.add(word);
    merged.push(word);
    added++;
  }
  return {
    text: merged.join("\n"),
    added,
    total: merged.length,
    truncated,
  };
}

/** 将草稿词表规范化为每行一项的导出纯文本（空表返回空串）。 */
export function formatPrivacyWordListExport(rawText: string): string {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const line of parseLines(rawText)) {
    if (seen.has(line)) continue;
    seen.add(line);
    unique.push(line);
  }
  return unique.length ? `${unique.join("\n")}\n` : "";
}

/** 读取本地词表文本文件，超 4 MB 立即拒绝以防内存飙升。 */
export async function readPrivacyWordListFile(file: {
  readonly size: number;
  text(): Promise<string>;
}): Promise<string> {
  if (!Number.isFinite(file.size) || file.size > MAX_PRIVACY_WORD_LIST_FILE_BYTES) {
    throw new Error("PRIVACY_WORD_LIST_TOO_LARGE");
  }
  return file.text();
}
