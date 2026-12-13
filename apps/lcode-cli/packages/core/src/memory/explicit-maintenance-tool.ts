import { join } from "node:path";
import { createHash } from "node:crypto";
import { marked } from "marked";
import { z } from "zod";
import {
  MaintenanceFileNameSchema,
  ProjectMemoryChangeSchema,
  type ProjectMemoryPort,
} from "@lcode/contracts";
import type { ToolEntry } from "../tool/types.js";
import {
  memoryToolMetadata,
  memoryToolPolicies,
  memoryReadPermission,
} from "../tool/handlers/memory-common.js";
import { resolveSafeMemoryFilePath } from "./memory-file-path.js";
import { MAINTENANCE_PAGE, type MemoryInventory } from "./explicit-context.js";

export const MAINTENANCE_TOOL = "MemoryMaintenance";
const offset = z.number().int().nonnegative().optional();
const fileName = z.string();
const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("session"), offset }),
  z.strictObject({ action: z.literal("read"), fileName, offset }),
  z.strictObject({ action: z.literal("write"), fileName, content: z.string() }),
  z.strictObject({ action: z.literal("delete_empty"), fileName }),
  z.strictObject({ action: z.literal("retire_merged"), fileName, target: z.string() }),
  z.strictObject({
    action: z.literal("retire_invalid"),
    fileName,
    reason: z.string().trim().min(1),
  }),
]);

function indexLinks(content: string) {
  const links = new Set<string>();
  marked.walkTokens(marked.lexer(content), (token) => {
    if (token.type !== "link" && token.type !== "image") return;
    const href = token.href.split(/[?#]/u)[0];
    if (href && !/^https?:\/\//iu.test(href))
      links.add(decodeURIComponent(href).replace(/^\.\//u, ""));
  });
  return [...links];
}

export function createExplicitMaintenanceTool(input: {
  readPage: NonNullable<ProjectMemoryPort["readContentPage"]>;
  maintain: NonNullable<ProjectMemoryPort["maintain"]>;
  root: string;
  inventory: MemoryInventory;
  session: string;
  turnId: string;
}): ToolEntry {
  const { root, inventory, session, readPage, maintain } = input;
  const files = new Map(inventory.entries.map((entry) => [entry.fileName, entry]));
  const reads = new Map<string, { hash: string; next?: number }>();
  const index = "MEMORY.md";
  let indexContent = "";
  function safePath(name: string, ordinary = false) {
    const path = join(root, name);
    if (
      !MaintenanceFileNameSchema.safeParse(name).success ||
      (!ordinary && !ProjectMemoryChangeSchema.shape.fileName.safeParse(name).success) ||
      !resolveSafeMemoryFilePath({
        rootDir: root,
        filePath: path,
        workspaceRoot: root,
        workingDirectory: root,
      })
    )
      throw new Error(`Unsafe memory path: ${name}`);
    return path;
  }
  function complete(name: string) {
    const read = reads.get(name);
    if (!read || read.next !== undefined) throw new Error(`Read every page of ${name} first`);
    return read.hash;
  }
  return {
    ...memoryToolPolicies,
    capability: "Maintain the active Project Memory during this explicit command",
    metadata: {
      ...memoryToolMetadata(
        MAINTENANCE_TOOL,
        "Read session by character offset and Markdown by UTF-8 byte offset (continue with nextOffset). Read all pages before replacing or retiring notes. Fix MEMORY.md links first. delete_empty requires a listed zero-byte file. retire_merged requires a complete read of a distinct verified target. retire_invalid requires a specific reason.",
        true,
      ),
      destructive: true,
      needsApproval: true,
    },
    permission: {
      ...memoryReadPermission,
      permission: "memory.explicit",
      reason: "Edit the active Project Memory",
      sideEffectScope: "workspace",
      needsApproval: true,
      patternSources: ["toolName"],
      alwaysAllowPatternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resolvePermissionCapability: (raw) => {
      const parsed = schema.safeParse(raw);
      return parsed.success && (parsed.data.action === "read" || parsed.data.action === "session")
        ? {
            readOnly: true,
            destructive: false,
            sideEffectScope: "none",
            needsApproval: false,
            // read（只读不同文件页）与 session（只读内存切片）不产生写入副作用，可并发执行以缩短盘点耗时。
            concurrentSafe: true,
            permission: memoryReadPermission,
          }
        : undefined;
    },
    inputSchema: z.toJSONSchema(schema),
    runtimeInputSchema: schema,
    outputSchema: { type: "object" },
    handler: async (raw, context) => {
      if (context.turnId !== input.turnId)
        throw new Error("Memory maintenance belongs to a different turn");
      const call = schema.parse(raw);
      const options = { signal: context.abortSignal, trace: context.traceContext };
      options.signal.throwIfAborted();
      if (call.action === "session") {
        const offset = call.offset ?? 0;
        return {
          content: session.slice(offset, offset + MAINTENANCE_PAGE),
          nextOffset:
            offset + MAINTENANCE_PAGE < session.length ? offset + MAINTENANCE_PAGE : undefined,
        };
      }
      const name = call.fileName;
      const path = safePath(name, call.action === "delete_empty");
      const base = { rootDir: root, fileName: name };
      const isIndex = name === index;
      if (name.toLowerCase() === "memory.md" && !isIndex)
        throw new Error("Use the canonical MEMORY.md index");
      if (call.action === "read") {
        const offset = call.offset ?? 0;
        const previous = reads.get(name);
        if (offset && previous?.next !== offset)
          throw new Error("Continue from the returned nextOffset");
        const page = await readPage(
          {
            ...base,
            offset,
            maxBytes: MAINTENANCE_PAGE,
            expectedHash: offset ? previous?.hash : undefined,
          },
          options,
        );
        reads.set(name, { hash: page.hash, next: page.nextOffset });
        if (isIndex) indexContent = (offset ? indexContent : "") + page.content;
        return { path, ...page };
      }
      if (inventory.status === "unavailable")
        throw new Error("Active directory inventory is incomplete");
      const entry = files.get(name);
      if (call.action === "write") {
        const expectedHash = entry || reads.has(name) ? complete(name) : null;
        const links = isIndex ? indexLinks(call.content) : [];
        for (const link of links) safePath(link);
        const hash = `sha256:${createHash("sha256").update(call.content).digest("hex")}`;
        await maintain({ ...base, ...call, expectedHash, links }, options);
        await readPage({ ...base, expectedHash: hash, maxBytes: MAINTENANCE_PAGE }, options);
        files.set(name, {
          fileName: name,
          kind: "file",
          sizeBytes: Buffer.byteLength(call.content, "utf8"),
        });
        // write 内部已通过 readPage + sha256 完成落盘核验，直接记录最新已读哈希避免模型平白多跑一轮二次 read。
        reads.set(name, { hash });
        if (isIndex) indexContent = call.content;
        return { path, status: "verified", hash };
      }
      if (!entry || entry.kind !== "file")
        throw new Error("Can only retire an inventoried regular file");
      const indexHash = files.has(index) || reads.has(index) ? complete(index) : null;
      if (indexHash) {
        for (const link of indexLinks(indexContent)) {
          // 旧索引可含 ../ 或编码别名。无法验证的路径要先修复，再允许删除源。
          safePath(link, true);
          if (link.toLowerCase() === name.toLowerCase())
            throw new Error(`Remove the index link to ${name} before retirement`);
        }
      }
      if (call.action === "delete_empty") {
        if (entry.sizeBytes !== 0 || !entry.revision)
          throw new Error("Expected an inventoried zero-byte file");
        await maintain({ ...base, ...call, revision: entry.revision, indexHash }, options);
      } else if (call.action === "retire_merged") {
        safePath(call.target);
        await maintain(
          {
            ...base,
            ...call,
            expectedHash: complete(name),
            targetHash: complete(call.target),
            indexHash,
          },
          options,
        );
      } else {
        await maintain({ ...base, ...call, expectedHash: complete(name), indexHash }, options);
      }
      files.delete(name);
      reads.delete(name);
      return { path, status: "verified_removed" };
    },
  };
}
