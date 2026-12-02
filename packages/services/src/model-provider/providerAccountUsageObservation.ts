import {
  providerUsageSnapshotSchema,
  type ProviderUsageRequest,
  type ProviderUsageSnapshot,
  type ProviderAccountQuotaWindow,
} from "@lcode/shared";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

export type ReadProviderUsage = (request: ProviderUsageRequest) => Promise<ProviderUsageSnapshot>;
const MODELS = ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"];

/** Agent usage 是本地观测，不能把局部历史伪装成 WorkBuddy 权威余额或固定窗口边界。 */
export async function readWorkBuddyUsageObservation(
  account: StoredAccount,
  readUsage: ReadProviderUsage | undefined,
  signal: AbortSignal,
): Promise<ProviderAccountQuotaWindow | undefined> {
  const channel = account.channelId;
  if ((channel !== "workbuddy" && channel !== "workbuddy-ai") || !readUsage) return;
  const providerId = "oauth:" + channel;
  try {
    const snapshots = await Promise.all(
      MODELS.map(async (modelId) =>
        providerUsageSnapshotSchema.parse(
          await readUsage({
            range: "24h",
            providerId,
            connectionId: account.connectionId,
            modelId,
            limit: 1,
          }),
        ),
      ),
    );
    signal.throwIfAborted();
    const groups = snapshots.flatMap((snapshot, index) =>
      snapshot.models.filter(
        (group) =>
          group.providerId === providerId &&
          group.authChannelId === channel &&
          group.accountConnectionId === account.connectionId &&
          group.modelId === MODELS[index],
      ),
    );
    if (!groups.length) return;
    // LCode inputTokens 已含 cache read；重复相加会高估免费模型用量。
    const used = groups.reduce((total, group) => total + group.inputTokens + group.outputTokens, 0);
    return {
      id: "workbuddy-free-local-24h",
      name: "Free tokens · LCode (24h)",
      kind: "informational",
      used,
      unit: "tokens",
      includedModelIds: MODELS,
      provenance: {
        source: "host-usage",
        since: new Date(Math.max(...snapshots.map((s) => s.since))).toISOString(),
        until: new Date(Math.min(...snapshots.map((s) => s.until))).toISOString(),
        knownRequests: groups.reduce((n, group) => n + group.knownUsageRequests, 0),
        totalRequests: groups.reduce((n, group) => n + group.requestCount, 0),
      },
    };
  } catch {
    signal.throwIfAborted();
    // 无活动 Agent 或本地历史不可用不能使成功的厂商额度读数失败。
    return;
  }
}
