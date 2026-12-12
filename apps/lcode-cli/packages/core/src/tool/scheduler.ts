// ============================================================
// Tool Scheduler - Tool execution scheduling
// ============================================================

import type { ModelToolSideEffectScope, ToolCallId } from "@lcode/contracts";
import { createCoreError, CoreErrorType } from "@lcode/contracts";

// -----------------------------------------------
// Types
// -----------------------------------------------

export type ToolResourceDomain = "workspace" | "session_todo" | "network";

export interface ToolSchedule {
  maxConcurrency?: number;
  items: ToolScheduleItem[];
  parallelGroups: ToolCallId[][];
  executionOrder: ToolCallId[];
}

export interface ToolScheduleItem {
  toolCallId: ToolCallId;
  toolName?: string;
  dependencies: ToolCallId[];
  /** 包含显式 dependsOn 与资源域公平读写/全局屏障边在内的最终 DAG 前驱集合。 */
  effectiveDependencies: ToolCallId[];
  canRunParallel: boolean;
  resourceDomain: ToolResourceDomain;
  globalBarrier?: boolean;
  readOnly?: boolean;
  destructive?: boolean;
  concurrentSafe?: boolean;
  sideEffectScope?: ModelToolSideEffectScope;
}

export interface ToolDependency {
  needsApproval?: boolean;
  alwaysAsk?: boolean;
  requiresUserInteraction?: boolean;
  stopTurnOnSuccess?: boolean;
  globalBarrier?: boolean;
  resourceDomain?: ToolResourceDomain;
  toolCallId: ToolCallId;
  toolName?: string;
  dependsOn: ToolCallId[];
  readOnly?: boolean;
  destructive?: boolean;
  concurrentSafe?: boolean;
  sideEffectScope?: ModelToolSideEffectScope;
}

// -----------------------------------------------
// Scheduler
// -----------------------------------------------

interface ToolSchedulerOptions {
  maxConcurrency?: number;
  readOnlyTools?: Set<string>;
}

const DEFAULT_MAX_CONCURRENCY = 10;

export class ToolScheduler {
  private itemsMap = new Map<ToolCallId, ToolScheduleItem>();
  private maxConcurrency: number;
  private readOnlyTools: Set<string>;

  constructor(options: ToolSchedulerOptions = {}) {
    this.maxConcurrency = options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY;
    this.readOnlyTools = options.readOnlyTools ?? READ_ONLY_TOOLS;
  }

  schedule(tools: ToolDependency[]): ToolSchedule {
    const items: ToolScheduleItem[] = tools.map((tool) => {
      const canRunParallel = this.canRunInParallel(tool);
      const resourceDomain = this.resolveResourceDomain(tool);
      const globalBarrier = this.isGlobalBarrier(tool);
      return {
        toolCallId: tool.toolCallId,
        toolName: tool.toolName,
        dependencies: tool.dependsOn,
        effectiveDependencies: [...tool.dependsOn],
        canRunParallel,
        resourceDomain,
        globalBarrier,
        readOnly:
          tool.readOnly ?? (tool.toolName ? this.readOnlyTools.has(tool.toolName) : undefined),
        destructive: tool.destructive,
        concurrentSafe: tool.concurrentSafe,
        sideEffectScope: tool.sideEffectScope,
      };
    });

    this.itemsMap = new Map(items.map((item) => [item.toolCallId, item]));

    const sorted = this.topologicalSort(items);
    this.applyResourceDomainRwLock(sorted);
    const groups = this.groupByParallel(sorted);
    this.validateNoCycles(groups);

    return {
      maxConcurrency: this.maxConcurrency,
      items,
      parallelGroups: groups,
      executionOrder: groups.flat(),
    };
  }

  private resolveResourceDomain(tool: ToolDependency): ToolResourceDomain {
    if (tool.resourceDomain) return tool.resourceDomain;
    if (tool.toolName === "TodoWrite" || tool.toolName === "TodoRead") return "session_todo";
    if (tool.sideEffectScope === "network") return "network";
    return "workspace";
  }

  private isGlobalBarrier(tool: ToolDependency): boolean {
    return Boolean(
      tool.globalBarrier ||
      tool.needsApproval ||
      tool.alwaysAsk ||
      tool.requiresUserInteraction ||
      tool.stopTurnOnSuccess ||
      tool.destructive,
    );
  }

  /**
   * 根因：旧调度器把任意 non-concurrentSafe 工具一律当成全局全组屏障，导致 TodoWrite 这类
   * 仅写 session 清单的工具也会打断前后工作区 Read/Grep/Glob 的并发执行。
   * 修复依据：借鉴 Codex RwLock 与 Claude Code 动态并发语义，按资源域生成公平 FIFO 读写
   * 依赖边；审批/交互/终止/破坏性/未知能力工具仍保持全局屏障。
   */
  private applyResourceDomainRwLock(sorted: ToolScheduleItem[]): void {
    let lastGlobalBarrier: ToolCallId | undefined;
    let activeSinceGlobal: ToolCallId[] = [];
    const domainState = new Map<
      ToolResourceDomain,
      { lastExclusive?: ToolCallId; readers: ToolCallId[] }
    >();

    for (const item of sorted) {
      const deps = new Set<ToolCallId>(item.dependencies);
      if (lastGlobalBarrier) deps.add(lastGlobalBarrier);

      if (item.globalBarrier) {
        for (const prev of activeSinceGlobal) deps.add(prev);
        lastGlobalBarrier = item.toolCallId;
        activeSinceGlobal = [];
        domainState.clear();
      } else {
        let state = domainState.get(item.resourceDomain);
        if (!state) {
          state = { readers: [] };
          domainState.set(item.resourceDomain, state);
        }
        if (!item.canRunParallel) {
          if (state.readers.length > 0) {
            for (const reader of state.readers) deps.add(reader);
          } else if (state.lastExclusive) {
            deps.add(state.lastExclusive);
          }
          state.lastExclusive = item.toolCallId;
          state.readers = [];
        } else {
          if (state.lastExclusive) deps.add(state.lastExclusive);
          state.readers.push(item.toolCallId);
        }
        activeSinceGlobal.push(item.toolCallId);
      }
      deps.delete(item.toolCallId);
      item.effectiveDependencies = [...deps];
    }
  }

  private canRunInParallel(tool: ToolDependency): boolean {
    if (
      tool.needsApproval ||
      tool.alwaysAsk ||
      tool.requiresUserInteraction ||
      tool.stopTurnOnSuccess
    )
      return false;
    const hasToolName = typeof tool.toolName === "string" && tool.toolName.length > 0;
    const hasSafetyMetadata =
      tool.readOnly !== undefined ||
      tool.destructive !== undefined ||
      tool.concurrentSafe !== undefined ||
      tool.sideEffectScope !== undefined;

    if (!hasToolName && !hasSafetyMetadata) {
      return true;
    }

    const readOnly =
      tool.readOnly ?? (hasToolName ? this.readOnlyTools.has(tool.toolName!) : false);
    if (tool.destructive) return false;
    if (
      tool.readOnly !== true &&
      ["workspace", "git", "system"].includes(tool.sideEffectScope ?? "")
    )
      return false;
    if (tool.concurrentSafe === true) return true;
    if (tool.concurrentSafe === false) return false;
    if (readOnly) return true;
    return tool.sideEffectScope === "none";
  }

  private topologicalSort(items: ToolScheduleItem[]): ToolScheduleItem[] {
    const result: ToolScheduleItem[] = [];
    const remaining = new Map(items.map((item) => [item.toolCallId, item]));
    const inDegree = new Map<string, number>();

    for (const item of items) {
      inDegree.set(item.toolCallId, item.dependencies.length);
    }

    const queue = items
      .filter((item) => item.dependencies.length === 0)
      .map((item) => item.toolCallId);

    while (queue.length > 0) {
      const current = queue.shift()!;
      const item = remaining.get(current);

      if (!item) continue;

      result.push(item);
      remaining.delete(current);

      for (const [toolId, depItem] of remaining) {
        if (depItem.dependencies.includes(current)) {
          const newDegree = (inDegree.get(toolId) ?? 0) - 1;
          inDegree.set(toolId, newDegree);
          if (newDegree === 0) {
            queue.push(toolId);
          }
        }
      }
    }

    if (remaining.size > 0) {
      throw createCoreError(
        CoreErrorType.InvalidStateTransition,
        "Circular dependency detected in tool scheduling",
        {
          context: {
            remaining: Array.from(remaining.keys()),
          },
          recoverable: false,
        },
      );
    }

    return result;
  }

  private groupByParallel(items: ToolScheduleItem[]): ToolCallId[][] {
    if (items.length === 0) return [];

    const levels = new Map<ToolCallId, number>();
    const byLevel = new Map<number, ToolScheduleItem[]>();

    for (const item of items) {
      const deps = item.effectiveDependencies;
      const dependencyLevel =
        deps.length === 0 ? -1 : Math.max(...deps.map((dep) => levels.get(dep) ?? 0));
      const level = dependencyLevel + 1;
      levels.set(item.toolCallId, level);
      const levelItems = byLevel.get(level) ?? [];
      levelItems.push(item);
      byLevel.set(level, levelItems);
    }

    const groups: ToolCallId[][] = [];
    const sortedLevels = Array.from(byLevel.keys()).sort((a, b) => a - b);

    for (const level of sortedLevels) {
      const levelGroup = (byLevel.get(level) ?? []).map((item) => item.toolCallId);
      if (levelGroup.length > 0) groups.push(levelGroup);
    }

    return groups;
  }

  private validateNoCycles(groups: ToolCallId[][]): void {
    for (const group of groups) {
      const groupSet = new Set(group);

      for (const toolId of group) {
        const item = this.itemsMap.get(toolId);
        if (!item) continue;

        for (const dep of item.effectiveDependencies) {
          if (groupSet.has(dep)) {
            throw createCoreError(
              CoreErrorType.InvalidStateTransition,
              `Circular dependency detected: ${toolId} depends on ${dep} in same group`,
              {
                context: { toolId, dependency: dep, group },
                recoverable: false,
              },
            );
          }
        }
      }
    }
  }
}

// -----------------------------------------------
// Default instance
// -----------------------------------------------

export const READ_ONLY_TOOLS = new Set([
  "Read",
  "Outline",
  "LSP",
  "Glob",
  "Grep",
  "WebSearch",
  "WebFetch",
  "TodoRead",
  "TodoWrite",
  "AskUserQuestion",
  "Skill",
]);

export const defaultToolScheduler = new ToolScheduler();
