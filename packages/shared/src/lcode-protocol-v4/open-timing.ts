import { z } from "zod";

const openTimingMsSchema = z.number().int().nonnegative().optional();
const openTimingCountSchema = z.number().int().nonnegative().optional();

/**
 * Desktop session 首次打开的低频诊断 timing；只挂在 conversation subscribe ACK，
 * 不进入 snapshot、delta、sessions-index 或 workspace-config。
 */
export const conversationOpenTimingSchema = z
  .object({
    version: z.literal(1),
    hostPrepareMs: openTimingMsSchema,
    providerRegistrySyncMs: openTimingMsSchema,
    taskMetaReadMs: openTimingMsSchema,
    cliRequestMs: openTimingMsSchema,
    cliBootstrapMs: openTimingMsSchema,
    cliSessionRestoreMs: openTimingMsSchema,
    /** CLI 冷恢复子阶段：激活/恢复持久化会话运行时（含 SQLite 读取与状态水合）。 */
    cliResumeMs: openTimingMsSchema,
    /** CLI 冷恢复子阶段：加载三源持久事件、尾窗文件摘要与运行时配置/用量种子。 */
    cliHydrateLoadMs: openTimingMsSchema,
    /** CLI 冷恢复子阶段：尾窗急切文件变更摘要重建耗时。 */
    cliFileChangesMs: openTimingMsSchema,
    /** CLI 冷恢复子阶段：ProductProjection 批量重放与动作收敛耗时。 */
    cliRehydrateMs: openTimingMsSchema,
    /** 冷打开阶段延后到 rowsRange 按需物化的历史文件变更轮次数。 */
    deferredFileChangeTurns: openTimingCountSchema,
    initialFrameEncodeMs: openTimingMsSchema,
    cliProcessState: z.enum(["spawned", "reused"]).optional(),
    sessionRuntimeState: z.enum(["cold", "warm"]).optional(),
    snapshotRowCount: openTimingCountSchema,
  })
  .strict();
export type ConversationOpenTiming = z.infer<typeof conversationOpenTimingSchema>;
