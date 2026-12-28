import {
  MaintenanceFileNameSchema,
  ProjectMemoryChangeSchema,
  type ProjectMemoryPort,
  type TraceContext,
} from "@lcode/contracts";
import type { MemoryInventory } from "./explicit-context.js";
import { parseMaintenanceLinks } from "./maintenance-links.js";
import { parseMemoryDocument } from "./recall/document.js";
import {
  MEMORY_RECALL_CORPUS_MAX_BYTES,
  MEMORY_RECALL_FILE_LIMIT,
  MEMORY_RECALL_INDEX_FILE_MAX_BYTES,
} from "./recall/constants.js";

interface Inspection {
  inventory: MemoryInventory;
  readPage: NonNullable<ProjectMemoryPort["readContentPage"]>;
  rootDir: string;
  signal: AbortSignal;
  trace?: TraceContext;
  muted: ReadonlySet<string>;
}

export interface MaintenanceAudit {
  index: "missing" | "checked" | "unverified";
  markdownBytes: number | null;
  unindexed: string[];
  broken: string[];
  duplicate: string[];
  invalid: number;
  unchecked: number;
  missingMetadata: string[];
  overlapCandidates: string[][];
}

const indexName = "MEMORY.md";
const isIndex = (name: string) => /(?:^|\/)memory\.md$/iu.test(name);
function safeName(name: string) {
  return (
    MaintenanceFileNameSchema.safeParse(name).success &&
    ProjectMemoryChangeSchema.shape.fileName.safeParse(name).success
  );
}

// 预检只生成文件名线索，不授予工具已读版本。截断、读取失败均不得作为已完整核对。
async function readWhole(input: Inspection, fileName: string) {
  const { rootDir, trace, signal } = input;
  try {
    const page = await input.readPage(
      { rootDir, fileName, maxBytes: MEMORY_RECALL_INDEX_FILE_MAX_BYTES },
      { trace, signal },
    );
    signal.throwIfAborted();
    if (
      page.nextOffset === undefined &&
      page.offset === 0 &&
      page.bytesRead === page.sizeBytes &&
      page.sizeBytes <= MEMORY_RECALL_INDEX_FILE_MAX_BYTES
    )
      return page.content;
  } catch {
    signal.throwIfAborted();
  }
  return undefined;
}

async function checkIndex(input: Inspection, topics: Set<string>, result: MaintenanceAudit) {
  const entry = input.inventory.entries.find((e) => e.fileName === indexName);
  if (!entry) {
    result.index = "missing";
    result.unindexed = [...topics];
    return;
  }
  if (entry.kind !== "file" || (entry.sizeBytes ?? 0) > MEMORY_RECALL_INDEX_FILE_MAX_BYTES) return;
  const content = await readWhole(input, indexName);
  if (content === undefined) return;
  let links: string[];
  try {
    links = parseMaintenanceLinks(content);
  } catch {
    // 旧索引的非法转义无法安全解析，不能把全部主题误报为孤立文件。
    return;
  }
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const name of links) {
    if (!safeName(name) || isIndex(name)) {
      result.invalid++;
      continue;
    }
    if (seen.has(name)) duplicate.add(name);
    seen.add(name);
  }
  result.index = "checked";
  result.duplicate = [...duplicate];
  result.unindexed = [...topics].filter((name) => !seen.has(name));
  result.broken = [...seen].filter((name) => !topics.has(name));
}

export async function auditMaintenance(
  input: Inspection,
  compareTopics: boolean,
): Promise<MaintenanceAudit> {
  const { inventory, signal, muted } = input;
  signal.throwIfAborted();
  const result: MaintenanceAudit = {
    index: "unverified",
    markdownBytes: null,
    unindexed: [],
    broken: [],
    duplicate: [],
    invalid: 0,
    unchecked: 0,
    overlapCandidates: [],
    missingMetadata: [],
  };
  if (inventory.status === "unavailable") return result;
  const files = inventory.entries.filter((e) => e.kind === "file" && safeName(e.fileName));
  if (files.every((f) => f.sizeBytes !== undefined))
    result.markdownBytes = files.reduce((total, f) => total + f.sizeBytes!, 0);
  const topics = files.filter((e) => !isIndex(e.fileName));
  await checkIndex(input, new Set(topics.map((e) => e.fileName)), result);
  if (!compareTopics) return result;
  const matches = new Map<string, Set<string>>();
  let bytes = 0,
    count = 0;
  for (const { fileName, sizeBytes } of topics) {
    if (muted.has(fileName) || sizeBytes === 0) continue;
    if (
      sizeBytes === undefined ||
      sizeBytes > MEMORY_RECALL_INDEX_FILE_MAX_BYTES ||
      count >= MEMORY_RECALL_FILE_LIMIT ||
      bytes + sizeBytes > MEMORY_RECALL_CORPUS_MAX_BYTES
    ) {
      result.unchecked++;
      continue;
    }
    count++;
    bytes += sizeBytes;
    const content = await readWhole(input, fileName);
    if (content === undefined) {
      result.unchecked++;
      continue;
    }
    const doc = parseMemoryDocument(content);
    if (!doc.type || !doc.description) result.missingMetadata.push(fileName);
    const body = doc.body.trim();
    if (!body) continue;
    const blocks = body
      .split(/\n[ \t]*\n/u)
      .map((text) => text.trim())
      .filter((text) => text.length >= 32 && !text.startsWith("#"));
    for (const text of [body, ...blocks]) {
      const key = (doc.type ?? "") + ":" + text;
      const names = matches.get(key) ?? new Set<string>();
      names.add(fileName);
      matches.set(key, names);
    }
  }
  // 相同正文与共同段落可能命中同一组。只列一次，禁止依据该分组直接退役文件。
  const grouped = new Map<string, string[]>();
  for (const names of matches.values()) {
    if (names.size < 2) continue;
    const group = [...names];
    grouped.set(JSON.stringify(group), group);
  }
  result.overlapCandidates = [...grouped.values()];
  return result;
}
