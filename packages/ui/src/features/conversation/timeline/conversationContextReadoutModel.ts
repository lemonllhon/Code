import {
  readProjectPromptPolicy,
  samePromptModel,
  type AppliedDirectoryInstruction,
  type InstructionProjectFacts,
  type PromptLibrary,
} from "@lcode/shared";
import type { ConversationRow, MemoryRecallItem } from "@lcode/shared/lcode-protocol-v4";

const COMPACT_RULE_SUMMARY_LIMIT = 2;

export interface ModelPromptReadout {
  matched: boolean;
  autoApplyDisabled: boolean;
  title: string | null;
  promptId?: string;
  version?: number;
  appliedInSession: boolean;
}

export interface ProjectRuleReadoutItem {
  key: string;
  displayPath: string;
  compactLabel: string;
  status: "loaded" | "facts";
  truncated: boolean;
  label?: string;
  rawPath?: string;
  revision?: string;
  facts?: InstructionProjectFacts;
}

export interface ProjectRulesReadout {
  items: ProjectRuleReadoutItem[];
  summaryNames: string[];
  overflowCount: number;
}

export interface MemoryRecallReadoutItem extends MemoryRecallItem {
  muted: boolean;
}

export interface MemoryRecallReadout {
  items: MemoryRecallReadoutItem[];
  activeCount: number;
  mutedCount: number;
  totalCount: number;
}

export interface ConversationContextReadoutModel {
  modelPrompt: ModelPromptReadout;
  projectRules: ProjectRulesReadout;
  memoryRecall: MemoryRecallReadout;
  hasAnySignal: boolean;
}

export interface BuildConversationContextReadoutInput {
  rows?: readonly ConversationRow[];
  mutedMemoryFilenames?: readonly string[];
  promptLibrary?: PromptLibrary | null;
  promptProjectKey?: string;
  currentModelSelection?: { providerId: string; modelId: string } | null;
  workspacePath?: string;
}

function normalizeSlashes(input: string): string {
  return input.replaceAll("\\", "/").replace(/\/+$/u, "");
}

function toRelativeDisplayPath(rawPath: string, roots: readonly string[]): string {
  const normalizedPath = normalizeSlashes(rawPath.trim());
  const lowerPath = normalizedPath.toLowerCase();
  for (const root of roots) {
    if (!root) continue;
    const normalizedRoot = normalizeSlashes(root.trim());
    if (!normalizedRoot) continue;
    const lowerRoot = normalizedRoot.toLowerCase();
    if (lowerPath === lowerRoot) {
      return normalizedPath.split("/").at(-1) || normalizedPath;
    }
    if (lowerPath.startsWith(`${lowerRoot}/`)) {
      return normalizedPath.slice(normalizedRoot.length + 1);
    }
  }
  return normalizedPath;
}

function compactRuleLabel(displayPath: string): string {
  const segments = displayPath.split("/").filter(Boolean);
  if (segments.length <= 2) return displayPath;
  return `${segments.at(-2)}/${segments.at(-1)}`;
}

function collectProjectRules(
  rows: readonly ConversationRow[],
  workspacePath?: string,
): ProjectRulesReadout {
  const byKey = new Map<string, ProjectRuleReadoutItem>();
  const addRule = (item: ProjectRuleReadoutItem) => {
    const existing = byKey.get(item.key);
    if (!existing) {
      byKey.set(item.key, item);
      return;
    }
    if (existing.status === "facts" && item.status === "loaded") {
      byKey.set(item.key, item);
      return;
    }
    const merged: ProjectRuleReadoutItem = {
      ...existing,
      truncated: existing.truncated || item.truncated,
      ...(existing.rawPath ? {} : item.rawPath ? { rawPath: item.rawPath } : {}),
      ...(existing.revision ? {} : item.revision ? { revision: item.revision } : {}),
      ...(existing.facts ? {} : item.facts ? { facts: item.facts } : {}),
    };
    byKey.set(item.key, merged);
  };

  for (const row of rows) {
    if (row.kind !== "turnHeader" || !row.directoryInstructions?.length) continue;
    for (const instruction of row.directoryInstructions as readonly AppliedDirectoryInstruction[]) {
      const roots = [instruction.memberRoot, workspacePath ?? ""].filter(Boolean);
      if (instruction.status === "loaded") {
        if (instruction.sources && instruction.sources.length > 0) {
          for (const source of instruction.sources) {
            const displayPath = toRelativeDisplayPath(source.path, roots);
            addRule({
              key: `loaded:${displayPath.toLowerCase()}`,
              displayPath,
              compactLabel: compactRuleLabel(displayPath),
              status: "loaded",
              truncated: source.truncated,
              rawPath: source.path,
              revision: source.revision,
              ...(instruction.label ? { label: instruction.label } : {}),
            });
          }
        } else if (instruction.path) {
          const displayPath = toRelativeDisplayPath(instruction.path, roots);
          addRule({
            key: `loaded:${displayPath.toLowerCase()}`,
            displayPath,
            compactLabel: compactRuleLabel(displayPath),
            status: "loaded",
            truncated: false,
            rawPath: instruction.path,
            ...(instruction.revision ? { revision: instruction.revision } : {}),
            ...(instruction.label ? { label: instruction.label } : {}),
          });
        }
      } else if (instruction.status === "facts") {
        const displayPath = toRelativeDisplayPath(
          instruction.facts?.root ?? instruction.directory,
          roots,
        );
        addRule({
          key: `facts:${displayPath.toLowerCase()}`,
          displayPath,
          compactLabel: compactRuleLabel(displayPath),
          status: "facts",
          truncated: false,
          ...(instruction.facts ? { facts: instruction.facts } : {}),
          ...(instruction.label ? { label: instruction.label } : {}),
        });
      }
    }
  }

  const items = [...byKey.values()];
  const summarySource = items.some((item) => item.status === "loaded")
    ? items.filter((item) => item.status === "loaded")
    : items;
  const summaryNames = summarySource
    .slice(0, COMPACT_RULE_SUMMARY_LIMIT)
    .map((item) => item.compactLabel);
  const overflowCount = Math.max(0, items.length - summaryNames.length);
  return { items, summaryNames, overflowCount };
}

function collectMemoryRecall(
  rows: readonly ConversationRow[],
  mutedMemoryFilenames?: readonly string[],
): MemoryRecallReadout {
  const mutedSet = new Set(mutedMemoryFilenames ?? []);
  const byFilename = new Map<string, MemoryRecallItem>();
  // 从最新轮向前归并：最近命中的记忆优先置顶，同时保留本会话早期命中的可见性。
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind !== "turnHeader" || !row.memoryRecall?.length) continue;
    for (const item of row.memoryRecall) {
      if (!byFilename.has(item.filename)) {
        byFilename.set(item.filename, item);
      }
    }
  }
  const items: MemoryRecallReadoutItem[] = [...byFilename.values()].map((item) => ({
    ...item,
    muted: mutedSet.has(item.filename),
  }));
  const mutedCount = items.filter((item) => item.muted).length;
  const activeCount = items.length - mutedCount;
  return {
    items,
    activeCount,
    mutedCount,
    totalCount: items.length,
  };
}

function resolveModelPromptReadout(input: {
  rows: readonly ConversationRow[];
  promptLibrary?: PromptLibrary | null;
  promptProjectKey?: string;
  currentModelSelection?: { providerId: string; modelId: string } | null;
}): ModelPromptReadout {
  const { rows, promptLibrary, promptProjectKey, currentModelSelection } = input;
  let latestMatchingSessionRequest:
    | {
        promptId: string;
        title: string;
        version: number;
      }
    | undefined;

  if (currentModelSelection) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind !== "turnHeader" || !row.promptRequests?.length) continue;
      for (let reqIndex = row.promptRequests.length - 1; reqIndex >= 0; reqIndex -= 1) {
        const req = row.promptRequests[reqIndex];
        if (!req || !samePromptModel(req, currentModelSelection)) continue;
        if (req.instruction) {
          latestMatchingSessionRequest = {
            promptId: req.instruction.promptId,
            title: req.instruction.promptTitle || req.instruction.title,
            version: req.instruction.version,
          };
        }
        break;
      }
      if (latestMatchingSessionRequest) break;
    }
  }

  if (promptLibrary && promptProjectKey && currentModelSelection) {
    const policy = readProjectPromptPolicy(promptLibrary, promptProjectKey, currentModelSelection);
    if (!policy.enabled) {
      return {
        matched: false,
        autoApplyDisabled: true,
        title: null,
        appliedInSession: false,
      };
    }
    if (policy.instruction) {
      return {
        matched: true,
        autoApplyDisabled: false,
        title: policy.instruction.promptTitle || policy.instruction.title,
        promptId: policy.instruction.promptId,
        version: policy.instruction.version,
        appliedInSession: Boolean(latestMatchingSessionRequest),
      };
    }
    return {
      matched: false,
      autoApplyDisabled: false,
      title: null,
      appliedInSession: false,
    };
  }

  // 只读或未加载本地提示词库时，仅回退展示与当前模型精确匹配的会话历史请求，绝不跨模型串味。
  if (latestMatchingSessionRequest) {
    return {
      matched: true,
      autoApplyDisabled: false,
      title: latestMatchingSessionRequest.title,
      promptId: latestMatchingSessionRequest.promptId,
      version: latestMatchingSessionRequest.version,
      appliedInSession: true,
    };
  }

  return {
    matched: false,
    autoApplyDisabled: false,
    title: null,
    appliedInSession: false,
  };
}

export function buildConversationContextReadoutModel(
  input: BuildConversationContextReadoutInput,
): ConversationContextReadoutModel {
  const rows = input.rows ?? [];
  const modelPrompt = resolveModelPromptReadout({
    rows,
    promptLibrary: input.promptLibrary,
    promptProjectKey: input.promptProjectKey,
    currentModelSelection: input.currentModelSelection,
  });
  const projectRules = collectProjectRules(rows, input.workspacePath);
  const memoryRecall = collectMemoryRecall(rows, input.mutedMemoryFilenames);
  return {
    modelPrompt,
    projectRules,
    memoryRecall,
    hasAnySignal:
      modelPrompt.matched || projectRules.items.length > 0 || memoryRecall.totalCount > 0,
  };
}
