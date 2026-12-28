import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  MaintenanceFileNameSchema,
  ProjectMemoryChangeSchema,
  isFileSystemPortError,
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
import { parseMaintenanceLinks } from "./maintenance-links.js";
import {
  assertPreservedMemory,
  assertSafeMergeReferences,
  keepSource,
  readMergeVersion,
} from "./maintenance-merge.js";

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

export interface VerifiedChange {
  hash?: string;
  action: "write" | "retire_merged" | "retire_invalid" | "delete_empty";
  fileName: string;
  target?: string;
}

export function createExplicitMaintenanceTool(input: {
  readPage: NonNullable<ProjectMemoryPort["readContentPage"]>;
  maintain: NonNullable<ProjectMemoryPort["maintain"]>;
  root: string;
  inventory: MemoryInventory;
  session: string;
  turnId: string;
  mutedFilenames?: ReadonlySet<string>;
  onVerifiedChange?: (event: VerifiedChange, verifiedHash?: string) => void;
}): ToolEntry {
  const { root, inventory, session, readPage, maintain } = input;
  const files = new Map(inventory.entries.map((entry) => [entry.fileName, entry]));
  const reads = new Map<string, { hash: string; next?: number }>();
  const index = "MEMORY.md";
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  const muted = new Set(Array.from(input.mutedFilenames ?? [], key));
  const edited = new Set<string>();
  const mergeAttempts = new Set<string>();
  const targets = new Map<string, string>();
  const unsafeDestinations = new Set<string>();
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
        "Read session by character offset and Markdown by UTF-8 byte offset (continue with nextOffset). Read all pages before replacing or retiring notes. Fix MEMORY.md links first. delete_empty requires a listed zero-byte file. For retire_merged, leave the source unchanged, preserve all original Markdown blocks in order in a distinct target with matching type and scope, read and verify it, and link it from MEMORY.md. Keep conflicts separate. Never use retire_invalid as a fallback; it requires a specific reason.",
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
      const current = key(name);
      if (call.action === "write") {
        const expectedHash = entry || reads.has(name) ? complete(name) : null;
        const links = isIndex ? parseMaintenanceLinks(call.content, true) : [];
        for (const link of links) safePath(link);
        // 本轮已承接其它记忆的文件必须始终可定位，并且后续合并不得再次丢弃先前事实。
        if (isIndex && targets.size) {
          const pointers = new Set(parseMaintenanceLinks(call.content));
          for (const target of targets.values())
            if (!pointers.has(target))
              keepSource(target, "retain the merged target link in MEMORY.md");
        }
        if (!isIndex && expectedHash) {
          // 普通改写可删减内容，但不能先覆盖已有目标的独有事实，再以该文件为依据删源。
          try {
            const before = await readMergeVersion(readPage, root, name, expectedHash, options);
            if (before) assertPreservedMemory(name, before, call.content);
          } catch (error) {
            if (
              targets.has(current) ||
              !isFileSystemPortError(error) ||
              error.code !== "stale_write"
            )
              throw error;
            unsafeDestinations.add(current);
          }
        }
        const hash = `sha256:${createHash("sha256").update(call.content).digest("hex")}`;
        // 写入后核验也可能失败，不能再用改写过的源证明旧事实已保留。
        edited.add(current);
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
        input.onVerifiedChange?.({ action: "write", fileName: name }, hash);
        return { path, status: "verified", hash };
      }
      if (!entry || entry.kind !== "file")
        throw new Error("Can only retire an inventoried regular file");
      if (call.action === "retire_merged") mergeAttempts.add(current);
      if (
        edited.has(current) ||
        targets.has(current) ||
        (call.action === "retire_invalid" && mergeAttempts.has(current))
      )
        keepSource(name, "do not retire an edited source, merge destination or rejected merge");
      const indexHash = files.has(index) || reads.has(index) ? complete(index) : null;
      if (indexHash) {
        for (const link of parseMaintenanceLinks(indexContent, true)) {
          // 旧索引可含 ../ 或编码别名。无法验证的路径要先修复，再允许删除源。
          safePath(link, true);
          if (key(link) === current)
            throw new Error(`Remove the index link to ${name} before retirement`);
        }
      }
      if (call.action === "delete_empty") {
        if (entry.sizeBytes !== 0 || !entry.revision)
          throw new Error("Expected an inventoried zero-byte file");
        await maintain({ ...base, ...call, revision: entry.revision, indexHash }, options);
      } else if (call.action === "retire_merged") {
        safePath(call.target);
        const destination = key(call.target);
        if (unsafeDestinations.has(destination))
          keepSource(
            name,
            "the destination must also preserve its pre-edit content and constraints",
          );
        if (
          destination === current ||
          /(?:^|\/)memory\.md$/u.test(destination) ||
          /(?:^|\/)memory\.md$/u.test(current) ||
          muted.has(current) ||
          muted.has(destination) ||
          files.get(call.target)?.kind !== "file"
        )
          keepSource(name, "use separate, unmuted, active topic files");
        if (!indexHash || !parseMaintenanceLinks(indexContent).includes(call.target))
          keepSource(name, "link the merge target in MEMORY.md first");
        const expectedHash = complete(name);
        const targetHash = complete(call.target);
        const [source, target] = await Promise.all([
          readMergeVersion(readPage, root, name, expectedHash, options, true),
          readMergeVersion(readPage, root, call.target, targetHash, options),
        ]);
        assertPreservedMemory(name, source, target);
        await assertSafeMergeReferences({
          name,
          source,
          target,
          destination: call.target,
          index: indexContent,
          entries: files.values(),
          readPage,
          rootDir: root,
          safePath,
          options,
        });
        await maintain(
          {
            ...base,
            ...call,
            expectedHash,
            targetHash,
            indexHash,
          },
          options,
        );
        targets.set(destination, call.target);
      } else {
        await maintain({ ...base, ...call, expectedHash: complete(name), indexHash }, options);
      }
      files.delete(name);
      reads.delete(name);
      input.onVerifiedChange?.(
        {
          action: call.action,
          fileName: name,
          ...(call.action === "retire_merged" ? { target: call.target } : {}),
        },
        call.action === "retire_merged" ? complete(call.target) : undefined,
      );
      return { path, status: "verified_removed" };
    },
  };
}
