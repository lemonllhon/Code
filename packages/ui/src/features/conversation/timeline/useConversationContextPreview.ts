import { useCallback, useEffect, useRef } from "react";
import type { IFileService, IMemoryService } from "@lcode/services";
import type { InstructionProjectFacts } from "@lcode/shared";
import type {
  MemoryRecallReadoutItem,
  ProjectRuleReadoutItem,
} from "./conversationContextReadoutModel.js";

const PREVIEW_CACHE_MAX_ENTRIES = 32;
const RULE_PREVIEW_MAX_BYTES = 16_384;
const PREVIEW_TEXT_MAX_CHARS = 12_000;

export type ContextRulePreviewResult =
  | { kind: "facts"; facts: InstructionProjectFacts }
  | { kind: "text"; content: string; truncated: boolean; empty: boolean }
  | { kind: "unavailable" }
  | { kind: "error"; message: string };

export type ContextMemoryPreviewResult =
  | { kind: "body"; body: string; description?: string; truncated: boolean; empty: boolean }
  | { kind: "fallback"; reason: "remote" | "unavailable" }
  | { kind: "error"; message: string };

export interface ParsedMemoryPreviewFrontmatter {
  description?: string;
  body: string;
}

/** 轻量剥离 Project Memory YAML frontmatter，保留正文与可选 description 摘要。 */
export function parseMemoryPreviewFrontmatter(content: string): ParsedMemoryPreviewFrontmatter {
  const normalized = content.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    return { body: normalized.trim() };
  }
  const endIndex = normalized.indexOf("\n---", 4);
  if (endIndex < 0) {
    return { body: normalized.trim() };
  }
  const afterFence = normalized.slice(endIndex + 4);
  if (afterFence.length > 0 && !afterFence.startsWith("\n")) {
    return { body: normalized.trim() };
  }
  const header = normalized.slice(4, endIndex);
  const body = afterFence.replace(/^\n+/u, "").trim();
  let description: string | undefined;
  for (const line of header.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key !== "description") continue;
    const rawValue = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/gu, "");
    if (rawValue) description = rawValue;
  }
  return { ...(description ? { description } : {}), body };
}

export function truncatePreviewText(
  text: string,
  maxChars = PREVIEW_TEXT_MAX_CHARS,
): { text: string; truncated: boolean } {
  const trimmed = text.replace(/\r\n/gu, "\n").trim();
  if (trimmed.length <= maxChars) {
    return { text: trimmed, truncated: false };
  }
  return {
    text: `${trimmed.slice(0, maxChars).trimEnd()}\n…`,
    truncated: true,
  };
}

function setBoundedCacheEntry<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= PREVIEW_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

export interface ContextPreviewLoader {
  loadRulePreview: (rule: ProjectRuleReadoutItem) => Promise<ContextRulePreviewResult>;
  loadMemoryPreview: (item: MemoryRecallReadoutItem) => Promise<ContextMemoryPreviewResult>;
}

/**
 * 纯无框架加载器工厂（便于单测与 Hook 共享）：
 * 负责会话级有界缓存、并发去重、过期丢弃，以及远端工作区零本地记忆盘读取隔离。
 */
export function createConversationContextPreviewLoader(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  isRemoteWorkspace: boolean;
  fileService?: Pick<IFileService, "readTextFile"> | null;
  memoryService?: Pick<IMemoryService, "readWorkspaceMemoryFile"> | null;
}): ContextPreviewLoader & { reset: () => void } {
  const { workspacePath, workspaceIdentity, isRemoteWorkspace, fileService, memoryService } =
    params;
  const ruleCache = new Map<string, ContextRulePreviewResult>();
  const memoryCache = new Map<string, ContextMemoryPreviewResult>();
  const ruleInFlight = new Map<string, Promise<ContextRulePreviewResult>>();
  const memoryInFlight = new Map<string, Promise<ContextMemoryPreviewResult>>();
  let generation = 0;

  const reset = () => {
    generation += 1;
    ruleCache.clear();
    memoryCache.clear();
    ruleInFlight.clear();
    memoryInFlight.clear();
  };

  const loadRulePreview = async (
    rule: ProjectRuleReadoutItem,
  ): Promise<ContextRulePreviewResult> => {
    if (rule.status === "facts") {
      return rule.facts ? { kind: "facts", facts: rule.facts } : { kind: "unavailable" };
    }
    if (!rule.rawPath || !fileService?.readTextFile) {
      return { kind: "unavailable" };
    }
    const cacheKey = `${rule.rawPath}::${rule.revision ?? ""}`;
    const cached = ruleCache.get(cacheKey);
    if (cached) return cached;
    const active = ruleInFlight.get(cacheKey);
    if (active) return active;

    const reqGeneration = generation;
    const promise = fileService
      .readTextFile({ path: rule.rawPath, offset: 0, length: RULE_PREVIEW_MAX_BYTES })
      .then((slice): ContextRulePreviewResult => {
        if (slice.isBinary) return { kind: "unavailable" };
        const bounded = truncatePreviewText(slice.content);
        const truncated =
          slice.truncated || slice.offset + slice.bytesRead < slice.totalBytes || bounded.truncated;
        const result: ContextRulePreviewResult = {
          kind: "text",
          content: bounded.text,
          truncated,
          empty: bounded.text.length === 0,
        };
        if (generation === reqGeneration) {
          setBoundedCacheEntry(ruleCache, cacheKey, result);
        }
        return result;
      })
      .catch(
        (error: unknown): ContextRulePreviewResult => ({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        if (ruleInFlight.get(cacheKey) === promise) {
          ruleInFlight.delete(cacheKey);
        }
      });

    ruleInFlight.set(cacheKey, promise);
    return promise;
  };

  const loadMemoryPreview = async (
    item: MemoryRecallReadoutItem,
  ): Promise<ContextMemoryPreviewResult> => {
    // 远端工作区的 IMemoryService 在宿主侧为本机实例，绝不拿远端会话去读本机记忆盘。
    if (isRemoteWorkspace) {
      return { kind: "fallback", reason: "remote" };
    }
    if (!workspacePath.trim() || !memoryService?.readWorkspaceMemoryFile) {
      return { kind: "fallback", reason: "unavailable" };
    }
    // 整理记忆后可能沿用原文件名，跨轮不能命中上一轮的正文或合并到仍在途的旧读取。
    const cacheKey = JSON.stringify([item.previewTurnId, item.filename]);
    const cached = memoryCache.get(cacheKey);
    if (cached) return cached;
    const active = memoryInFlight.get(cacheKey);
    if (active) return active;

    const reqGeneration = generation;
    const promise = memoryService
      .readWorkspaceMemoryFile({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        fileName: item.filename,
      })
      .then((file): ContextMemoryPreviewResult => {
        const parsed = parseMemoryPreviewFrontmatter(file.content);
        const bounded = truncatePreviewText(parsed.body);
        const result: ContextMemoryPreviewResult = {
          kind: "body",
          body: bounded.text,
          ...(parsed.description ? { description: parsed.description } : {}),
          truncated: bounded.truncated,
          empty: bounded.text.length === 0,
        };
        if (generation === reqGeneration) {
          setBoundedCacheEntry(memoryCache, cacheKey, result);
        }
        return result;
      })
      .catch(
        (error: unknown): ContextMemoryPreviewResult => ({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        if (memoryInFlight.get(cacheKey) === promise) {
          memoryInFlight.delete(cacheKey);
        }
      });

    memoryInFlight.set(cacheKey, promise);
    return promise;
  };

  return { loadRulePreview, loadMemoryPreview, reset };
}

export function useConversationContextPreview(params: {
  sessionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  isRemoteWorkspace: boolean;
  fileService?: Pick<IFileService, "readTextFile"> | null;
  memoryService?: Pick<IMemoryService, "readWorkspaceMemoryFile"> | null;
}): ContextPreviewLoader {
  const {
    sessionId,
    workspacePath,
    workspaceIdentity,
    isRemoteWorkspace,
    fileService,
    memoryService,
  } = params;
  const loaderRef = useRef<ReturnType<typeof createConversationContextPreviewLoader> | null>(null);
  const scopeKeyRef = useRef<string>("");
  const scopeKey = `${sessionId ?? ""}::${workspacePath}::${workspaceIdentity ?? ""}::${String(isRemoteWorkspace)}`;

  if (!loaderRef.current || scopeKeyRef.current !== scopeKey) {
    loaderRef.current?.reset();
    loaderRef.current = createConversationContextPreviewLoader({
      workspacePath,
      workspaceIdentity,
      isRemoteWorkspace,
      fileService,
      memoryService,
    });
    scopeKeyRef.current = scopeKey;
  }

  useEffect(() => {
    const current = loaderRef.current;
    return () => {
      current?.reset();
    };
  }, [scopeKey]);

  const loadRulePreview = useCallback(
    (rule: ProjectRuleReadoutItem) => loaderRef.current!.loadRulePreview(rule),
    [],
  );

  const loadMemoryPreview = useCallback(
    (item: MemoryRecallReadoutItem) => loaderRef.current!.loadMemoryPreview(item),
    [],
  );

  return { loadRulePreview, loadMemoryPreview };
}
