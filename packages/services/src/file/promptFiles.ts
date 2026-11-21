import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  applyPromptLibraryChange,
  emptyPromptLibrary,
  instructionFileSaveSchema,
  instructionFileScopeSchema,
  promptLibraryChangeSchema,
  promptLibrarySchema,
  type InstructionFile,
  type InstructionFileSave,
  type InstructionFileScope,
  type PromptLibraryChange,
} from "@lcode/shared";
import {
  acquireFileLock,
  findInstructionProjectRoot,
  findWorkspaceInstructionFile,
  personalInstructionPath,
} from "@lcode/shared/node";
import { atomicWriteText } from "../fs/atomicFileUtils.js";

const MAX_LIBRARY_BYTES = 4 * 1024 * 1024;

async function readOptional(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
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
  const current = workingDirectory
    ? await findWorkspaceInstructionFile(
        workingDirectory,
        await findInstructionProjectRoot(workingDirectory),
        ["AGENTS.md"],
      )
    : undefined;
  const path = workingDirectory
    ? (current?.filePath ?? join(workingDirectory, "AGENTS.md"))
    : personalInstructionPath();
  const bytes = await readOptional(path);
  return {
    path,
    ...(workingDirectory ? { workingDirectory } : {}),
    revision: bytes ? createHash("sha256").update(bytes).digest("hex") : null,
    content: bytes?.toString("utf8") ?? "",
  };
}

async function locked<T>(path: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const release = await acquireFileLock(path, [25, 50, 100, 200], 100, 8000);
  try {
    return await operation();
  } finally {
    await release();
  }
}

export function createPromptFileOperations(libraryPath: string) {
  const readPromptLibrary = async () => {
    const bytes = await readOptional(libraryPath);
    return bytes
      ? promptLibrarySchema.parse(JSON.parse(bytes.toString("utf8")))
      : emptyPromptLibrary();
  };
  return {
    readInstructionFile: (scope: InstructionFileScope) =>
      readInstruction(instructionFileScopeSchema.parse(scope)),
    async saveInstructionFile(input: InstructionFileSave) {
      const request = instructionFileSaveSchema.parse(input);
      const original = await readInstruction(request.scope);
      if (original.path !== request.expectedPath)
        throw new Error("Instruction file target changed");
      return locked(original.path, async () => {
        const current = await readInstruction(request.scope);
        // 文件可能由 Git 或其他编辑器替换，比较实际路径与内容版本后才允许写入。
        if (
          current.path !== request.expectedPath ||
          current.revision !== request.expectedRevision
        ) {
          throw new Error("Instruction file changed. Reload it before saving.");
        }
        await atomicWriteText(current.path, request.content, { useFileLock: false });
        return readInstruction(request.scope);
      });
    },
    readPromptLibrary,
    async changePromptLibrary(input: { expectedRevision: number; change: PromptLibraryChange }) {
      const change = promptLibraryChangeSchema.parse(input.change);
      return locked(libraryPath, async () => {
        const library = await readPromptLibrary();
        if (library.revision !== input.expectedRevision) {
          throw new Error("Prompt library changed. Reload it before saving.");
        }
        const updated = applyPromptLibraryChange(library, change, randomUUID());
        const encoded = JSON.stringify(updated);
        if (Buffer.byteLength(encoded) > MAX_LIBRARY_BYTES) {
          throw new Error("Prompt library exceeds the supported storage size");
        }
        await atomicWriteText(libraryPath, encoded, { useFileLock: false });
        return updated;
      });
    },
  };
}
