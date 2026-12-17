import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  isRemoteWorkspaceIdentity,
  lcodeProtocolMethods,
  lcodeSessionStateSnapshotSchema,
  resolveWorkspaceKey,
  type LCodeSessionStateSnapshot,
} from "@lcode/shared";
import {
  runtimeMemoryBudget,
  RuntimeMemoryBudgetError,
  type RuntimeMemoryLease,
  type RuntimeMemoryRole,
} from "@lcode/shared/node";
import type { LCodeAgentReadSessionParams, LCodeAgentWorkspaceTarget } from "./lcodeAgent.js";
import type {
  AgentStartupSource,
  LCodeAgentProcessManager,
  LCodeAgentProcessManagerOptions,
} from "./lcodeAgentProcessManager.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

const E2E_COVERAGE_PRELOAD_SOURCE = `
const { takeCoverage } = require("node:v8");
const { writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const coverageDirectory = process.env.NODE_V8_COVERAGE;
let coverageFlushStarted = false;
for (const signal of process.platform === "win32"
  ? ["SIGINT", "SIGTERM"]
  : ["SIGINT", "SIGTERM", "SIGHUP"]) {
  const flushCoverage = () => {
    if (coverageFlushStarted) return;
    coverageFlushStarted = true;
    if (coverageDirectory) {
      writeFileSync(
        resolve(coverageDirectory, \`coverage-signal-\${process.pid}.marker\`),
        signal,
      );
    }
    try {
      takeCoverage();
    } catch (error) {
      if (coverageDirectory) {
        writeFileSync(
          resolve(coverageDirectory, \`coverage-signal-error-\${process.pid}.txt\`),
          error instanceof Error ? error.stack || error.message : String(error),
        );
      }
    }
    if (process.listenerCount(signal) !== 1) return;
    setTimeout(() => {
      process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 129);
    }, 1000);
  };
  process.prependListener(signal, flushCoverage);
}
if (coverageDirectory) {
  writeFileSync(resolve(coverageDirectory, \`coverage-ready-\${process.pid}.marker\`), "");
}
`;

export function buildE2EAgentCoverageEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const artifactDir = env.LCODE_E2E_ARTIFACT_DIR?.trim();
  if (env.LCODE_E2E_COVERAGE !== "1" || !artifactDir) {
    return {};
  }
  const directory = resolve(artifactDir, "coverage", "raw", "cli");
  mkdirSync(directory, { recursive: true });
  const preloadPath = resolve(directory, "lcode-e2e-coverage-preload.cjs");
  // CLI bundle 未压缩时解析耗时可能超过 E2E 的早退窗口，普通 shutdown
  // handler 尚未注册就收到 SIGTERM。用 NODE_OPTIONS preload 在解析 bundle 前接管落盘。
  writeFileSync(preloadPath, E2E_COVERAGE_PRELOAD_SOURCE, "utf8");
  const requireOption = `--require=${JSON.stringify(preloadPath)}`;
  return {
    NODE_OPTIONS: [env.NODE_OPTIONS?.trim(), requireOption].filter(Boolean).join(" "),
    NODE_V8_COVERAGE: directory,
  };
}

export async function acquireAgentMemoryLeaseWithPressureReclaim(input: {
  role: RuntimeMemoryRole;
  lane: string | undefined;
  startupSource: AgentStartupSource;
  workspaceKey: string;
  inheritedNodeOptions: string | undefined;
  canRetry: () => boolean;
  reclaimMemoryUnderPressure?: LCodeAgentProcessManagerOptions["reclaimMemoryUnderPressure"];
  onRefused: (error: RuntimeMemoryBudgetError) => void;
}): Promise<RuntimeMemoryLease> {
  try {
    return await runtimeMemoryBudget.acquire(input.role, {
      nodeOptions: input.inheritedNodeOptions,
    });
  } catch (firstError) {
    let finalError: unknown = firstError;
    if (firstError instanceof RuntimeMemoryBudgetError && input.reclaimMemoryUnderPressure) {
      // 原因：闲置的 plugin / mcp-status 辅助进程或无活跃任务的空闲工作区进程可能占住最后可用预算，
      // 导致用户启动会话时直接触发 RUNTIME_MEMORY_BUDGET_EXCEEDED。
      // 修复依据：首次预算不足时触发受保护的按需空闲回收，确认至少一个空闲进程整树退出并归还租约后仅重试一次准入。
      const reclaimed = await input
        .reclaimMemoryUnderPressure({
          role: input.role,
          ...(input.lane ? { lane: input.lane } : {}),
          startupSource: input.startupSource,
          workspaceKey: input.workspaceKey,
        })
        .catch(() => false);
      if (reclaimed && input.canRetry()) {
        try {
          return await runtimeMemoryBudget.acquire(input.role, {
            nodeOptions: input.inheritedNodeOptions,
          });
        } catch (retryError) {
          finalError = retryError;
        }
      }
    }
    if (finalError instanceof RuntimeMemoryBudgetError) {
      input.onRefused(finalError);
    }
    throw finalError;
  }
}

export function createAgentServiceMemoryReclaimer(deps: {
  injectedReclaimer?: LCodeAgentProcessManagerOptions["reclaimMemoryUnderPressure"];
  getProcessManager: () => LCodeAgentProcessManager;
  getPluginProcessManager: () => LCodeAgentProcessManager;
  getMcpStatusProcessManager: () => LCodeAgentProcessManager;
  cancelWaitingWorkspaceStartup: (workspaceKey: string) => void;
}): NonNullable<LCodeAgentProcessManagerOptions["reclaimMemoryUnderPressure"]> {
  return async (context) => {
    if (await deps.injectedReclaimer?.(context)) {
      return true;
    }
    const mcpManager = deps.getMcpStatusProcessManager();
    const pluginManager = deps.getPluginProcessManager();
    if (!context.lane) {
      const [mcpReclaimed, pluginReclaimed] = await Promise.all([
        mcpManager.reclaimIdleImmediate(),
        pluginManager.reclaimIdleImmediate(),
      ]);
      if (mcpReclaimed + pluginReclaimed > 0) {
        return true;
      }
      const chatManager = deps.getProcessManager();
      for (const candidate of chatManager.listLiveWorkspaces()) {
        const candidateKey = resolveWorkspaceKey(candidate);
        if (candidateKey === context.workspaceKey) continue;
        if (
          (candidate as LCodeAgentWorkspaceTarget).workspaceIdentity &&
          isRemoteWorkspaceIdentity((candidate as LCodeAgentWorkspaceTarget).workspaceIdentity!)
        ) {
          continue;
        }
        deps.cancelWaitingWorkspaceStartup(candidateKey);
        if (await chatManager.releaseIdleWorkspace(candidate)) {
          return true;
        }
      }
      return false;
    }
    if (context.lane === "plugin") {
      return (await mcpManager.reclaimIdleImmediate()) > 0;
    }
    if (context.lane === "mcp-status") {
      return (await pluginManager.reclaimIdleImmediate()) > 0;
    }
    return false;
  };
}

export async function requestSessionReadWithProjectionCompat(input: {
  client: LCodeProtocolClient;
  params: LCodeAgentReadSessionParams;
  getUnrecognizedTopLevelKeys: (error: unknown) => string[];
}): Promise<LCodeSessionStateSnapshot> {
  const send = (omitProjectionProfile: boolean) =>
    input.client.request(
      lcodeProtocolMethods.sessionRead,
      {
        sessionId: input.params.sessionId,
        deliveryKind: input.params.deliveryKind,
        messageLimit: input.params.messageLimit,
        afterSeq: input.params.afterSeq,
        ...(input.params.projectionProfile !== undefined && !omitProjectionProfile
          ? { projectionProfile: input.params.projectionProfile }
          : {}),
      },
      lcodeSessionStateSnapshotSchema,
    );
  try {
    return await send(false);
  } catch (error) {
    if (
      input.params.projectionProfile !== undefined &&
      input.getUnrecognizedTopLevelKeys(error).includes("projectionProfile")
    ) {
      return await send(true);
    }
    throw error;
  }
}
