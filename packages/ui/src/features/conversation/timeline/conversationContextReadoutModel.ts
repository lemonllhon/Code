import {
  readProjectPromptPolicy,
  samePromptModel,
  type AppliedDirectoryInstruction,
  type InstructionProjectFacts,
  type PromptLibrary,
} from "@lcode/shared";
import {
  normalizeMutedMemoryFilename,
  type ConversationRow,
  type MemoryRecallItem,
} from "@lcode/shared/lcode-protocol-v4";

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
  historical?: boolean;
  previewTurnId?: string;
}

export interface MemoryRecallReadout {
  turnId?: string;
  currentCount: number;
  current: MemoryRecallReadoutItem[];
  history: MemoryRecallReadoutItem[];
  muted: MemoryRecallReadoutItem[];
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
  const mutedSet = new Set<string>();
  for (const raw of mutedMemoryFilenames ?? []) {
    const filename = normalizeMutedMemoryFilename(raw);
    if (filename) mutedSet.add(filename);
  }
  const seen = new Set<string>();
  const result: MemoryRecallReadout = { currentCount: 0, current: [], history: [], muted: [] };
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind !== "turnHeader") continue;
    // 最新轮即使还没有召回数据也必须划定边界，否则旧命中会一直冒充本轮命中。
    const current = result.turnId === undefined;
    if (current) result.turnId = row.turnId;
    for (const item of row.memoryRecall ?? []) {
      if (seen.has(item.filename)) continue;
      const muted = mutedSet.has(item.filename);
      // 屏蔽决定后续轮次，不能把恢复的纯候选补算成本轮注入。旧快照只能按当前屏蔽状态估计。
      const injected = item.injected ?? !muted;
      if (!muted && !injected) continue;
      seen.add(item.filename);
      if (current && injected) result.currentCount++;
      const entry = { ...item, muted, previewTurnId: result.turnId };
      if (muted) {
        result.muted.push(entry);
      } else if (current) {
        result.current.push(entry);
      } else {
        result.history.push({ ...entry, historical: true });
      }
    }
  }
  // 尾部窗口可能不再包含屏蔽时的轮头，恢复入口仍以会话配置为准。
  for (const filename of mutedSet) {
    if (!seen.has(filename))
      result.muted.push({ filename, title: filename, muted: true, previewTurnId: result.turnId });
  }
  return result;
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
      modelPrompt.matched ||
      projectRules.items.length > 0 ||
      memoryRecall.currentCount > 0 ||
      memoryRecall.history.length > 0 ||
      memoryRecall.muted.length > 0,
  };
}
