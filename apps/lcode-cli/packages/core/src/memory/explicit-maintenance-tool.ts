import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  MaintenanceFileNameSchema,
  ProjectMemoryChangeSchema,
  createFileSystemError,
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
const readActions = [
  z.strictObject({ action: z.literal("session"), offset }),
  z.strictObject({ action: z.literal("read"), fileName, offset }),
] as const;
const jointActions = [
  ...readActions,
  z.strictObject({ action: z.literal("write"), fileName, content: z.string() }),
  z.strictObject({ action: z.literal("retire_merged"), fileName, target: z.string() }),
] as const;
const readOnlySchema = z.discriminatedUnion("action", readActions);
const jointSchema = z.discriminatedUnion("action", jointActions);
const fullSchema = z.discriminatedUnion("action", [
  ...jointActions,
  z.strictObject({ action: z.literal("delete_empty"), fileName }),
  z.strictObject({
    action: z.literal("retire_invalid"),
    fileName,
    reason: z.string().trim().min(1),
  }),
]);

// 部分模型适配器会将 oneOf 展平；描述中也需明确每个动作能用的字段，避免混用。
const readScope =
  "Use a relative fileName under the active root. For read, copy activeInventory.entries[].fileName. This tool cannot access AGENTS.md or alternate files. Compare alternate names and byte sizes only.";
const readInstructions =
  readScope +
  " read takes fileName and optional offset (UTF-8 bytes, starting at 0). session takes only offset (characters), starting with nextSessionOffset if provided. Continue each file or session only at its own nextOffset. Stop when absent.";
const writeInstructions =
  "write takes only fileName and content. Read all pages before replacing or retiring notes. Only retire_merged takes fileName (unchanged source) and target (distinct relative fileName). Preserve all original Markdown blocks in order in a target with matching type and scope. Verify the target and update MEMORY.md links to it before retirement. Keep conflicts separate.";
const cleanupInstructions =
  "delete_empty requires fileName of a listed zero-byte file. retire_invalid requires fileName and a specific reason. Never use it as a fallback.";

export const readOnlyMaintenanceContract = {
  description: readInstructions,
  inputSchema: z.toJSONSchema(readOnlySchema),
};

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
  onlyInAlternate?: ReadonlySet<string>;
  session: string;
  turnId: string;
  joint?: boolean;
  readOnly?: boolean;
  mutedFilenames?: ReadonlySet<string>;
  onVerifiedChange?: (event: VerifiedChange, verifiedHash?: string) => void;
}): ToolEntry {
  const { root, inventory, session, readPage, maintain } = input;
  const schema = input.readOnly ? readOnlySchema : input.joint ? jointSchema : fullSchema;
  const description = [
    readInstructions,
    !input.readOnly && writeInstructions,
    !input.readOnly && !input.joint && cleanupInstructions,
  ]
    .filter(Boolean)
    .join(" ");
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
      throw new Error(`Unsafe memory path: ${readScope}`);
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
      ...memoryToolMetadata(MAINTENANCE_TOOL, description, true),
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
    // 仅提示缺参时，模型会在 target、fileName 等字段间反复试错。给出本轮有效的参数组合。
    getInputValidationHint: () => description,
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
        // 清单已证明仅另一处有该文件，不向活动根发起试读。经核验的新写入会更新 files。
        if (input.onlyInAlternate?.has(name) && !files.has(name))
          throw createFileSystemError({
            code: "not_found",
            message:
              "Alternate-only file. Compare its name and size in alternateDiff. Do not request its contents.",
          });
        const offset = call.offset ?? 0;
        const previous = reads.get(name);
        // 记忆文件按 UTF-8 字节分页，不能用会话偏移或文本长度推算下一页。
        if (offset && previous?.next !== offset) {
          if (!previous) throw new Error("File not started. Start at offset 0.");
          if (previous.next === undefined)
            throw new Error("End of file reached. Do not request another page.");
          throw new Error(`Continue this file at nextOffset ${previous.next}.`);
        }
        let page;
        try {
          page = await readPage(
            {
              ...base,
              offset,
              maxBytes: MAINTENANCE_PAGE,
              expectedHash: offset ? previous?.hash : undefined,
            },
            options,
          );
        } catch (error) {
          options.signal.throwIfAborted();
          // 清单外同名文件缺失时说明可读范围，避免模型改用其他根目录反复尝试。
          const missing = isFileSystemPortError(error)
            ? error.code === "not_found"
            : error instanceof Error && "code" in error && error.code === "ENOENT";
          if (files.has(name) || !missing) throw error;
          throw createFileSystemError({
            code: "not_found",
            message: `File missing from the active root. Do not retry. ${readScope}`,
          });
        }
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
