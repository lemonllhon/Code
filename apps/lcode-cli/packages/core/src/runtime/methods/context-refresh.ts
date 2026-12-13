import { countContextPrefixMessages } from "../deps.js";
import type { Model } from "../deps.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { usesAutomaticDirectoryInstructions } from "./turn-directory-instructions.js";
import { buildContextHistoryEntries } from "./context-history-entries.js";

export interface PreparedContextPrefixRefresh {
  commit(): void;
  entries: readonly RuntimeMessageEntry[];
}

export function rebuildContextPrefix(
  runtime: AgentRuntimeInternal,
  options: { model?: Model; turnRequestEntries?: readonly RuntimeMessageEntry[] } = {},
): readonly RuntimeMessageEntry[] {
  const prepared = prepareContextPrefixRefresh(runtime, options);
  prepared.commit();
  return prepared.entries;
}

export function prepareContextPrefixRefresh(
  runtime: AgentRuntimeInternal,
  options: { model?: Model; turnRequestEntries?: readonly RuntimeMessageEntry[] } = {},
): PreparedContextPrefixRefresh {
  if (!runtime.contextBuilder || !runtime.contextInitialized) {
    // 首轮 context 初始化前，model/outputStyle/language 变更只能刷新同步预览，
    // 不能把 config-only fallback envInfo 写入 config.envInfo。否则真实 context source
    // 会以为 envInfo 已由外部显式提供，跳过平台和 git 探测。
    const contextBuilder = runtime.contextBuilder
      ? runtime.createContextBuilderFromSnapshot(
          runtime.createConfigOnlyContextSnapshot(runtime.workingDirectory),
          runtime.memoryRoot,
          {
            memoryIndexContent: runtime.memoryIndexContent,
            model: options.model,
            persistEnvInfo: false,
          },
        )
      : undefined;
    return {
      entries: options.turnRequestEntries ?? runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      commit: () => {
        if (contextBuilder) runtime.contextBuilder = contextBuilder;
      },
    };
  }

  const contextSnapshot =
    runtime.contextSourceSnapshot ??
    runtime.createConfigOnlyContextSnapshot(runtime.workingDirectory);
  const contextBuilder = runtime.createContextBuilderFromSnapshot(
    contextSnapshot,
    runtime.memoryRoot,
    {
      memoryIndexContent: runtime.memoryIndexContent,
      model: options.model,
      // prepare 阶段不得提前改 runtime.config；成功提交时再写入与旧 helper 相同的 envInfo。
      persistEnvInfo: false,
    },
  );
  const effectiveContextResult = contextBuilder.build();
  const contextEntries = buildContextHistoryEntries(effectiveContextResult);
  const canonicalEntries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const canonicalConversationEntries = canonicalEntries.slice(
    countContextPrefixMessages(canonicalEntries),
  );
  const historyReplacement = runtime.messageHistory.prepareMessagesReplacement([
    ...contextEntries,
    ...canonicalConversationEntries,
  ]);
  const turnEntries = options.turnRequestEntries;
  const entries = turnEntries
    ? [...contextEntries, ...turnEntries.slice(countContextPrefixMessages(turnEntries))]
    : historyReplacement.entries;
  return {
    entries,
    commit: () => {
      runtime.config.envInfo = contextSnapshot.envInfo;
      runtime.contextBuilder = contextBuilder;
      runtime.latestContextBuildResult = effectiveContextResult;
      historyReplacement.commit();
    },
  };
}

export async function refreshPersonalInstructions(
  runtime: AgentRuntimeInternal,
  signal: AbortSignal,
): Promise<void> {
  const previous = runtime.contextSourceSnapshot;
  const port = runtime.contextSourcePort;
  const config = runtime.config.userInstructions;
  const taskType = runtime.config.taskType;
  if (
    !previous ||
    !port ||
    !config ||
    runtime.config.subagentContext ||
    (taskType && taskType !== "interactive" && taskType !== "fork")
  )
    return;
  const personalOnly = usesAutomaticDirectoryInstructions(runtime) || config.scope === "personal";
  const options = {
    ...config,
    workingDirectory: config.workingDirectory ?? runtime.workingDirectory,
    ...(personalOnly ? { scope: "personal" as const } : {}),
  };
  try {
    let userInstructions;
    if (personalOnly && port.readPersonalInstructions) {
      userInstructions = await port.readPersonalInstructions(options, { signal });
    } else {
      const refreshed = await port.resolveContextSources(
        {
          workingDirectory: runtime.workingDirectory,
          envInfo: previous.envInfo,
          projectContext: previous.projectContext,
          userInstructions: options,
        },
        { signal },
      );
      if (refreshed.diagnostics.some((entry) => entry.code === "user_instructions_read_failed"))
        throw new Error("Unable to read the configured instructions");
      userInstructions = refreshed.userInstructions;
    }
    signal.throwIfAborted();
    // 新输入沿用初始化所选的规则范围；旧端口也保留其显式文件优先级。
    runtime.contextSourceSnapshot = { ...previous, userInstructions };
  } catch {
    signal.throwIfAborted();
    runtime.logger?.warn("Unable to refresh personal instructions", {
      event: "runtime.context.personal_instructions_refresh_failed",
      module: "core.runtime",
      sessionId: runtime.sessionId,
    });
  }
}
