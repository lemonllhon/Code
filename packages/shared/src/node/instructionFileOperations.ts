import { createHash } from "node:crypto";
import { open, lstat, stat, unlink } from "node:fs/promises";
import { join, isAbsolute, resolve } from "node:path";
import {
  instructionFileScopeSchema,
  instructionFileSaveSchema,
  instructionUndoSchema,
  type InstructionFile,
  type InstructionFileSave,
  type InstructionFileScope,
  type InstructionUndo,
} from "../domains/extensions/instructionFileContract.js";
import {
  findInstructionProjectRoot,
  inspectDirectoryInstructions,
  personalInstructionPath,
} from "./instructionFiles.js";
import { withFileLock } from "./privateFilePersistence.js";
import { fileReceiptStore } from "./ruleFileReceipts.js";
async function readOptional(path: string): Promise<Buffer | null> {
  try {
    const handle = await open(path, "r");
    try {
      // 预览可能被截断，编辑必须读到完整正文。限制读取量，超长文件通过原编辑器维护。
      const limit = 4 * 131072;
      const { size } = await handle.stat();
      if (size > limit) throw new Error(`Rule file exceeds the editing limit: ${path}`);
      const bytes = Buffer.alloc(size + 1);
      let count = 0;
      while (count < bytes.length) {
        const { bytesRead } = await handle.read(bytes, count, bytes.length - count, count);
        if (!bytesRead) break;
        count += bytesRead;
      }
      if (count > size) throw new Error(`Rule file changed while reading: ${path}`);
      return bytes.subarray(0, count);
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function readInstruction(scope: InstructionFileScope): Promise<InstructionFile> {
  if (scope.kind === "project" && !isAbsolute(scope.workingDirectory)) {
    throw new Error("Project instructions require an absolute working directory");
  }
  const workingDirectory = scope.kind === "project" ? resolve(scope.workingDirectory) : undefined;
  let path = personalInstructionPath();
  let automatic;
  let effectiveContent;
  if (scope.kind === "project" && workingDirectory) {
    const boundary =
      scope.memberRoot ?? (await findInstructionProjectRoot(workingDirectory)) ?? workingDirectory;
    if (!(await stat(workingDirectory)).isDirectory())
      throw new Error("Rule directory is unavailable");
    const { content, ...source } = await inspectDirectoryInstructions(workingDirectory, boundary);
    if (source.status === "unavailable")
      throw new Error("Rule directory is unavailable or outside its member");
    const exact = join(workingDirectory, "AGENTS.md");
    path = scope.target === "directory" ? exact : (source.path ?? exact);
    if (
      (
        await lstat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        })
      )?.isSymbolicLink()
    )
      throw new Error("Cannot edit a linked project rule file");
    automatic = { ...source, path: source.path ?? exact };
    if (source.sources) effectiveContent = content;
  }
  const bytes = await readOptional(path);
  const content = bytes
    ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
    : "";
  if (content.length > 131072) throw new Error(`Rule file exceeds the editing limit: ${path}`);
  return {
    path,
    ...(workingDirectory
      ? { workingDirectory, directoryTargetPath: join(workingDirectory, "AGENTS.md") }
      : {}),
    revision: bytes ? createHash("sha256").update(bytes).digest("hex") : null,
    content,
    ...(effectiveContent !== undefined ? { effectiveContent } : {}),
    ...(automatic ? { automatic } : {}),
  };
}

/** 仅合并具有唯一完整行锚点的替换。增加、删除或有歧义的编辑保留冲突。 */
function mergeRuleReplacement(
  request: InstructionFileSave,
  current: InstructionFile,
): string | undefined {
  const base = request.baseContent;
  if (
    !base ||
    !request.targetId ||
    !current.revision ||
    createHash("sha256").update(base).digest("hex") !== request.expectedRevision
  )
    return;
  const lines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const original = lines(base),
    edited = lines(request.content),
    latest = lines(current.content);
  if (original.length !== edited.length) return;
  const changes = original.flatMap((line, index) => (line === edited[index] ? [] : [index]));
  if (changes.length !== 1) return;
  const index = changes[0]!;
  const anchor = original[index]!;
  if (!anchor.trim() || original.indexOf(anchor) !== original.lastIndexOf(anchor)) return;
  const target = latest.indexOf(anchor);
  if (target < 0 || target !== latest.lastIndexOf(anchor)) return;
  latest[target] = edited[index]!;
  const merged = latest.join("");
  return merged.length <= 131072 ? merged : undefined;
}

export function createInstructionFileOperations(
  libraryPath: string,
  writeText: (
    path: string,
    content: string,
    options: { createOnly?: boolean; beforeRename: () => Promise<void> },
  ) => Promise<void>,
) {
  async function readWithReceipt(scope: InstructionFileScope) {
    const file = await readInstruction(scope);
    if (scope.kind !== "project") return file;
    const store = await fileReceiptStore(libraryPath, file.path);
    file.targetId = store.targetId;
    file.directoryTargetId =
      file.directoryTargetPath === file.path
        ? store.targetId
        : (await fileReceiptStore(libraryPath, file.directoryTargetPath!)).targetId;
    const receipt = await store.read();
    if (receipt?.state === "saved" && receipt.after === file.revision)
      file.lastOperationId = receipt.id;
    if (receipt?.state === "prepared") file.pendingOperationId = receipt.id;
    return file;
  }
  return {
    readInstructionFile: (scope: InstructionFileScope) =>
      readWithReceipt(instructionFileScopeSchema.parse(scope)),
    async saveInstructionFile(input: InstructionFileSave) {
      const request = instructionFileSaveSchema.parse(input);
      const original = await readInstruction(request.scope);
      if (original.path !== request.expectedPath)
        throw new Error("Instruction file target changed");
      return withFileLock(original.path, async () => {
        const current = await readInstruction(request.scope);
        const store =
          request.operationId && request.scope.kind === "project"
            ? await fileReceiptStore(libraryPath, current.path)
            : undefined;
        if (request.targetId && request.targetId !== store?.targetId)
          throw new Error("Rule checkout changed. Reopen the file.");
        const next = store?.prepare(request, current);
        const prior = next && (await store?.read(next.id));
        if (prior && next && prior.id === next.id) {
          if (prior.signature !== next.signature)
            throw new Error("Rule operation ID reused with different content");
          if (prior.state === "saved" && current.revision === prior.after)
            return readWithReceipt(request.scope);
          if (prior.state !== "prepared" || current.revision !== request.expectedRevision)
            throw new Error(
              "Rule write outcome changed or is unknown. Inspect the file before continuing.",
            );
        }
        // 文件可能由 Git 或其他编辑器替换，比较实际路径与内容版本后才允许写入。
        const content =
          current.revision === request.expectedRevision
            ? request.content
            : mergeRuleReplacement(request, current);
        if (current.path !== request.expectedPath || content === undefined) {
          throw new Error("Instruction file changed. Reload it before saving.");
        }
        if (next) next.after = createHash("sha256").update(content).digest("hex");
        if (store && next) await store.write(next);
        await writeText(current.path, content, {
          createOnly: current.revision === null,
          beforeRename: async () => {
            const latest = await readInstruction(request.scope);
            if (
              latest.path !== current.path ||
              latest.revision !== current.revision ||
              (store &&
                (await fileReceiptStore(libraryPath, latest.path)).targetId !== store.targetId)
            )
              throw new Error("Instruction file changed. Reload it before saving.");
          },
        });
        if (store && next) await store.write({ ...next, state: "saved" });
        return readWithReceipt(request.scope);
      });
    },
    async queryInstructionOperation(input: InstructionUndo) {
      const request = instructionUndoSchema.parse(input);
      const current = await readInstruction(request.scope);
      if (current.path !== request.expectedPath || request.scope.kind !== "project")
        throw new Error("Rule operation target changed");
      return withFileLock(current.path, async () => {
        const store = await fileReceiptStore(libraryPath, current.path);
        const record = await store.read(request.operationId);
        return record?.state ?? ("unsent" as const);
      });
    },
    async undoInstructionFile(input: InstructionUndo) {
      const request = instructionUndoSchema.parse(input);
      const file = await readInstruction(request.scope);
      if (request.scope.kind !== "project" || file.path !== request.expectedPath)
        throw new Error("Rule undo target changed");
      return withFileLock(file.path, async () => {
        const store = await fileReceiptStore(libraryPath, file.path);
        const prior = await store.read();
        if (!prior || prior.id !== request.operationId || prior.state !== "saved")
          throw new Error("No matching saved rule operation");
        const verify = async () => {
          const current = await readInstruction(request.scope);
          if (current.path !== file.path || current.revision !== prior.after)
            throw new Error("Rule changed after saving");
        };
        await verify();
        if (prior.before === null) await unlink(file.path);
        else
          await writeText(file.path, prior.before, {
            beforeRename: verify,
          });
        await store.write({ ...prior, state: "undone" });
        return readWithReceipt(request.scope);
      });
    },
  };
}
