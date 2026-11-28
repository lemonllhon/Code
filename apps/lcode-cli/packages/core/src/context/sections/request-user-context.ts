// ============================================================
// Request User Context Section Builder
// ============================================================

import { join } from "node:path";

import { formatProjectMemoryIndexContent } from "../../memory/index-content.js";
import type {
  ContextSection,
  ResolvedUserInstructionSource,
  ResolvedUserInstructions,
} from "../types.js";
import { estimateTokens } from "../utils.js";

export function buildRequestUserContextSection(input: {
  userInstructions?: ResolvedUserInstructions;
  memoryIndexContent?: string;
  preparedMemoryIndexContent?: string;
  memoryRoot?: string;
}): ContextSection | null {
  const built = buildRequestUserContextContent(input);
  if (!built) {
    return null;
  }
  const { content, sourceCharacters } = built;

  return {
    name: "Request User Context",
    source: "request_user_context",
    injectionTarget: "meta_user",
    cacheHint: "dynamic",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    sourceCharacters,
    preview: content.slice(0, 100),
  };
}

function buildRequestUserContextContent(input: {
  userInstructions?: ResolvedUserInstructions;
  memoryIndexContent?: string;
  preparedMemoryIndexContent?: string;
  memoryRoot?: string;
}): {
  content: string;
  sourceCharacters: { userInstructions: number; memoryIndex: number };
} | null {
  const sections: string[] = [];

  const instructionContent = input.userInstructions
    ? buildInstructionContent(input.userInstructions)
    : null;
  if (instructionContent) {
    sections.push(
      "# agentsMd\nFollow the applicable user and workspace instructions below.\n\n" +
        instructionContent,
    );
  }

  const memoryIndexContent = buildProjectMemoryIndexContent(
    input.memoryRoot,
    input.preparedMemoryIndexContent ??
      (input.memoryIndexContent && formatProjectMemoryIndexContent(input.memoryIndexContent)),
  );
  if (memoryIndexContent) {
    sections.push(memoryIndexContent);
  }

  if (sections.length === 0) {
    return null;
  }

  // 规则段和索引段分别标明来源，自动记忆仅作为历史资料。
  const content = sections.join("\n\n");
  return {
    content,
    sourceCharacters: {
      userInstructions: instructionContent?.length ?? 0,
      memoryIndex: memoryIndexContent?.length ?? 0,
    },
  };
}

function buildProjectMemoryIndexContent(
  memoryRoot: string | undefined,
  indexContent: string | undefined,
): string | null {
  if (!memoryRoot || !indexContent) return null;

  return [
    `Contents of ${join(memoryRoot, "MEMORY.md")} (user's auto-memory, persists across conversations):`,
    "",
    "Historical project memory. Verify relevant facts against current instructions and evidence.",
    indexContent,
  ].join("\n");
}

function buildInstructionContent(instructions: ResolvedUserInstructions): string | null {
  const sections = normalizedInstructionSources(instructions)
    .map((source) => buildInstructionSourceContent(source))
    .filter((content): content is string => content !== null);

  return sections.length > 0 ? sections.join("\n\n") : null;
}

function normalizedInstructionSources(
  instructions: ResolvedUserInstructions,
): ResolvedUserInstructionSource[] {
  if (instructions.sources && instructions.sources.length > 0) {
    return instructions.sources;
  }

  return [
    {
      scope: "workspace",
      filePath: instructions.filePath,
      fileName: instructions.fileName,
      content: instructions.content,
      bytesRead: instructions.bytesRead,
      sizeBytes: instructions.sizeBytes,
      truncated: instructions.truncated,
    },
  ];
}

function buildInstructionSourceContent(source: ResolvedUserInstructionSource): string | null {
  const body = source.truncated
    ? `${source.content}\n\n[File truncated: ${source.fileName}]`
    : source.content;
  const trimmedBody = body.trim();
  if (!trimmedBody) {
    return null;
  }

  return [
    `Contents of ${source.filePath} (${formatInstructionSourceScope(source.scope)}):`,
    "",
    trimmedBody,
  ].join("\n");
}

function formatInstructionSourceScope(scope: ResolvedUserInstructionSource["scope"]): string {
  return scope === "user" ? "user default instructions" : "workspace instructions";
}
