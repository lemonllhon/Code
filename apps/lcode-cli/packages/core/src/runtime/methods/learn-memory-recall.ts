import { memoryEffectWorkspaceKey } from "../../memory/effect-observation.js";
import type { VerifiedChange } from "../../memory/explicit-maintenance-tool.js";
import { ProjectMemoryRecallIndex } from "../../memory/recall/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

export async function verifyLearnMemoryRecall(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  query: string,
  changes: readonly VerifiedChange[],
  options?: { explicitTopic?: boolean; expectedRoot?: string },
): Promise<string> {
  const en = runtime.config.language?.startsWith("en");
  const heading = en ? "Topic recall check · " : "主题召回复核 · ";
  const unavailable = heading + (en ? "Unable to verify." : "未能核验。");
  const { memoryRoot: rootDir, fileSystemPort: fileSystem, mutedMemoryFilenames } = runtime;
  if (options?.expectedRoot && options.expectedRoot !== rootDir) return unavailable;

  const topics = new Map<string, string | undefined>();
  for (const change of changes) {
    if (change.action === "write") {
      if (!/(?:^|\/)memory\.md$/iu.test(change.fileName)) topics.set(change.fileName, change.hash);
    } else {
      topics.delete(change.fileName);
      if (change.action === "retire_merged" && change.target)
        topics.set(change.target, change.hash ?? topics.get(change.target));
    }
  }
  const existing = topics.size === 0;
  if (existing && options?.explicitTopic !== true) return "";
  const unspecified =
    heading +
    (en
      ? "Not verified. Specify a topic using `/learn --memory <topic>`."
      : "未指定主题，未能核验。请使用 `/learn --memory 具体主题` 复查。");
  if (!query.trim()) return unspecified;
  const { turnAbortSignal: signal, turnTraceContext: traceContext } = state;
  signal.throwIfAborted();
  if (
    !rootDir ||
    !fileSystem ||
    !runtime.config.memory?.enabled ||
    runtime.config.memory.use === false
  )
    return unavailable;

  try {
    // 独立索引复用真实排序、屏蔽和注入预算。普通轮次的准备流程会刷新屏蔽存储并记录曝光，不用于复核。
    const memory = runtime.config.memory;
    let partial = false;
    const result = await new ProjectMemoryRecallIndex().recall({
      query: query.trim(),
      rootDir,
      fileSystem,
      mutedFilenames: mutedMemoryFilenames,
      signal,
      traceContext,
      ...(memory.rankingExperimentEnabled === true
        ? {
            rankingExperiment: {
              workspaceKey: memoryEffectWorkspaceKey(
                memory.workspaceIdentity,
                runtime.workspaceRoot,
              ),
              onUnavailable: () => {
                partial = true;
              },
            },
          }
        : {}),
    });
    signal.throwIfAborted();
    if (runtime.memoryRoot !== rootDir || runtime.mutedMemoryFilenames !== mutedMemoryFilenames)
      return unavailable;
    const { health } = result;
    // “继续”等输入不会触发扫描，缺少健康信息不能当作真实零命中。
    if (!health) return unspecified;
    partial ||= Boolean(health.scanLimited || health.failedFileCount || health.truncatedFileCount);
    const hits = new Set<string>();
    for (const { filename, sourceHash } of result.results) {
      if (existing) {
        hits.add(filename);
        continue;
      }
      if (!topics.has(filename)) continue;
      const expected = topics.get(filename);
      if (!expected || sourceHash !== expected) partial = true;
      else hits.add(filename);
    }
    const names = [...hits].map(
      (name) =>
        "`" + name.replaceAll("`", "ˋ").replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, "�") + "`",
    );
    return (
      heading +
      [
        existing
          ? (en ? "Existing memories recalled " : "已有记忆命中 ") + hits.size
          : (en ? "Updated topics recalled " : "变更主题命中 ") + hits.size + "/" + topics.size,
        ...names,
        ...(partial ? [en ? "Incomplete verification" : "核验不完整"] : []),
      ].join(" · ")
    );
  } catch {
    signal.throwIfAborted();
    return unavailable;
  }
}
