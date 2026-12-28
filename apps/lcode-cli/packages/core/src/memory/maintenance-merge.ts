import { isDeepStrictEqual } from "node:util";
import { posix } from "node:path";
import { marked } from "marked";
import { parseDocument } from "yaml";
import {
  createFileSystemError,
  MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES,
  PROJECT_MEMORY_FILE_MAX_BYTES,
  type ProjectMemoryOperationOptions,
  type ProjectMemoryPort,
} from "@lcode/contracts";
import { MEMORY_RECALL_TYPES } from "./recall/types.js";
import { MEMORY_RECALL_CORPUS_MAX_BYTES, MEMORY_RECALL_FILE_LIMIT } from "./recall/constants.js";
import { localMemoryReferences } from "./maintenance-links.js";
import type { MemoryInventory } from "./explicit-context.js";

export function keepSource(path: string, reason: string, cause?: unknown): never {
  throw createFileSystemError({
    code: "stale_write",
    path,
    cause,
    message: `Kept ${path}: ${reason}. Leave uncertain notes separate and report the reason.`,
  });
}

export async function readMergeVersion(
  read: NonNullable<ProjectMemoryPort["readContentPage"]>,
  rootDir: string,
  fileName: string,
  expectedHash: string,
  options: ProjectMemoryOperationOptions,
  source = false,
) {
  // 只复核这两个有上限的版本，不为整次盘点缓存所有正文。
  const maxBytes = source ? MEMORY_GOVERNANCE_OP_CONTENT_MAX_BYTES : PROJECT_MEMORY_FILE_MAX_BYTES;
  const page = await read({ rootDir, fileName, expectedHash, maxBytes }, options);
  if (page.hash !== expectedHash || page.nextOffset !== undefined || page.sizeBytes > maxBytes)
    keepSource(fileName, "version changed or content exceeds verification and undo limits");
  return page.content;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitNote(fileName: string, content: string) {
  let body = content.replace(/^\uFEFF/u, "").replaceAll("\r\n", "\n");
  let fields: Record<string, unknown> = {};
  if (body.startsWith("---\n")) {
    const lines = body.split("\n");
    const end = lines.indexOf("---", 1);
    if (end < 0) keepSource(fileName, "unfinished frontmatter");
    const document = parseDocument(lines.slice(1, end).join("\n"));
    if (document.errors.length || document.warnings.length)
      keepSource(fileName, "invalid frontmatter");
    let parsed: unknown;
    try {
      parsed = document.toJS({ maxAliasCount: 0 });
    } catch (error) {
      keepSource(fileName, "invalid frontmatter or unsupported aliases", error);
    }
    if (!isRecord(parsed)) keepSource(fileName, "invalid frontmatter fields");
    fields = parsed;
    body = lines.slice(end + 1).join("\n");
  }
  const metadata = fields.metadata ?? {};
  if (!isRecord(metadata)) keepSource(fileName, "invalid metadata");
  const type = metadata.type ?? fields.type;
  if (
    (metadata.type && fields.type && metadata.type !== fields.type) ||
    (type !== undefined && !MEMORY_RECALL_TYPES.some((value) => type === value))
  )
    keepSource(fileName, "invalid or conflicting memory type");
  // 名称、召回提示及原始会话允许不同，类型、作用域、有效期和未知约束不能静默丢弃。
  delete fields.name;
  delete fields.description;
  delete fields.type;
  delete fields.metadata;
  delete metadata.originSessionId;
  delete metadata.type;
  if (metadata.node_type === "memory") delete metadata.node_type;
  if (metadata.locked || fields.locked) keepSource(fileName, "locked memory");
  const parts: string[] = [];
  const lines: string[] = [];
  for (const block of marked.lexer(body)) {
    if (block.type === "space") continue;
    if (block.type === "list") {
      for (const item of block.items) {
        parts.push(item.raw.trimEnd());
        for (const token of item.tokens) {
          if (token.type === "text" || token.type === "paragraph")
            lines.push(...token.raw.split("\n"));
        }
      }
    } else {
      parts.push(block.raw.trimEnd());
      // 多个键值行可处于同一个段落中。代码示例保持原文，但不能当成实际配置。
      if (block.type === "paragraph") lines.push(...block.raw.split("\n"));
    }
  }
  if (!parts.length || !body.trim()) keepSource(fileName, "empty memory body");
  return { parts, lines, policy: { fields, metadata, type } };
}

export function assertPreservedMemory(fileName: string, original: string, merged: string) {
  const source = splitNote(fileName, original);
  const target = splitNote(fileName, merged);
  if (!isDeepStrictEqual(source.policy, target.policy))
    keepSource(fileName, "different memory type, scope, validity or metadata");
  // 只允许逐段原文覆盖。不能用相似度、子串或代码示例证明独有事实已保留。
  let matched = 0;
  for (const part of target.parts) if (part === source.parts[matched]) matched++;
  if (matched !== source.parts.length)
    keepSource(fileName, "preserve every original Markdown block in order in the target first");
  const values = new Map<string, string>();
  for (const line of target.lines) {
    const pair = /^([\p{L}\p{N}_. -]{1,80})\s*[:：=]\s*(.+)$/u.exec(line);
    if (!pair) continue;
    const key = pair[1]!.trim().toLowerCase();
    const value = pair[2]!.trim();
    if (!key || value.startsWith("//")) continue;
    if (values.has(key) && values.get(key) !== value)
      keepSource(fileName, "conflicting values for a labeled fact");
    values.set(key, value);
  }
}

export async function assertSafeMergeReferences(input: {
  name: string;
  destination: string;
  source: string;
  target: string;
  index: string;
  entries: Iterable<MemoryInventory["entries"][number]>;
  readPage: NonNullable<ProjectMemoryPort["readContentPage"]>;
  rootDir: string;
  safePath: (name: string) => string;
  options: ProjectMemoryOperationOptions;
}) {
  const { name, destination, rootDir, options } = input;
  function references(owner: string, body: string) {
    try {
      return localMemoryReferences(body);
    } catch (error) {
      keepSource(name, `cannot verify Markdown references in ${owner}`, error);
    }
  }
  if (
    posix.dirname(name) !== posix.dirname(destination) &&
    references(name, input.source).some((href) => !posix.isAbsolute(href))
  )
    keepSource(name, "moving a note with relative links or images changes what they reference");

  const key = (file: string) => posix.normalize(file).normalize("NFC").toLowerCase();
  function check(owner: string, body: string) {
    for (const href of references(owner, body)) {
      const resolved = posix.isAbsolute(href)
        ? href.slice(1)
        : posix.join(posix.dirname(owner), href);
      if (key(resolved) === key(name)) keepSource(name, `${owner} still references the source`);
    }
  }
  check(destination, input.target);
  check("MEMORY.md", input.index);
  // 仅顺序预检活动清单，既不跟随文中路径，也不把其他正文当作工具显式读过的版本。
  let count = 0;
  let remaining = MEMORY_RECALL_CORPUS_MAX_BYTES;
  for (const entry of input.entries) {
    const { fileName, kind, sizeBytes } = entry;
    if (
      kind !== "file" ||
      !/\.md$/iu.test(fileName) ||
      fileName === name ||
      fileName === destination ||
      fileName === "MEMORY.md"
    )
      continue;
    const maxBytes = Math.min(remaining, PROJECT_MEMORY_FILE_MAX_BYTES);
    if (++count > MEMORY_RECALL_FILE_LIMIT || maxBytes < 4 || (sizeBytes ?? 0) > maxBytes)
      keepSource(name, `cannot verify ${fileName} within the link scan budget`);
    let page;
    try {
      options.signal?.throwIfAborted();
      input.safePath(fileName);
      page = await input.readPage({ rootDir, fileName, maxBytes }, options);
    } catch (error) {
      options.signal?.throwIfAborted();
      keepSource(name, `cannot verify references in ${fileName}`, error);
    }
    if (page.nextOffset !== undefined || page.sizeBytes > maxBytes)
      keepSource(name, `cannot verify all references in ${fileName}`);
    remaining -= page.sizeBytes;
    check(fileName, page.content);
  }
}
