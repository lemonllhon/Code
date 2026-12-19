import { z } from "zod";
import { modelSelectionSchema } from "../domains/providers/model-selection.js";
import { mutedMemoryFilenamesSchema } from "./memory-recall.js";

// ── config──
export const executionShellStateSchema = z
  .object({
    name: z.string().min(1),
    path: z.string().min(1).optional(),
    dialect: z.enum([
      "cmd",
      "git-bash",
      "posix",
      "powershell",
      "fish",
      "sh",
      "nushell",
      "custom",
      "legacy-shell",
    ]),
    source: z.enum(["auto-detected", "user-config", "legacy-fallback"]),
  })
  .strict();
export type ExecutionShellState = z.infer<typeof executionShellStateSchema>;

export const sessionSpeedFallbackSchema = z.strictObject({
  eventId: z.string().min(1),
  turnId: z.string().min(1),
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
});

export const sessionConfigStateSchema = z.object({
  /** Runtime 上次任务实际采用的快照；缺失表示未知，不能从设置草稿推断。 */
  executionShell: executionShellStateSchema.optional(),
  /** Session 接受并持久化的稀疏选择意图；provider/model/thought 仅为 UI effective 投影。 */
  modelSelection: modelSelectionSchema.optional(),
  /** 主会话中已成功完成的降档重试，供 Composer 定向更新下一次发送的草稿。 */
  speedFallback: sessionSpeedFallbackSchema.optional(),
  provider: z.string(),
  model: z.string(),
  thought: z.string(),
  // 思考档位是当前模型的能力，不是 workspace/UI 偏好。
  // default 仅用于兼容旧快照；新 agent 必须从 runtime 投影实际集合。
  thoughtLevels: z.array(z.string()).default([]),
  followupMode: z.enum(["queue", "guide"]),
  // additive（冻结面演进，同 meta 的裁决口径）：agent 协作模式（core CollaborationMode）。
  // 必须带 default 才不破坏旧快照/旧发送端的解析；投影经 SessionModeChanged 事件更新。
  mode: z.string().default("build"),
  /** 最近权限状态事件身份；旧 Host 缺失时由客户端兼容原 mode 变化。 */
  permissionModeVersion: z.string().min(1).optional(),
  planEnabled: z.boolean().optional(),
  /** 明确权限切换；草稿按 ID 消费一次。旧快照无 mode 的授权仍表示 yolo。 */
  permissionGrant: z
    .object({
      interactionId: z.string().min(1),
      mode: z.enum(["build", "edit", "yolo"]).optional(),
    })
    .optional(),
  /** 最近工具转换的关联，供草稿定向同步；不新增可见历史事件。 */
  planTransition: z
    .object({
      toolCallId: z.string(),
      planEnabled: z.boolean(),
    })
    .optional(),
  /** 本会话用户手动屏蔽的记忆召回文件名集合（相对 memoryRoot，排斥后续轮次注入，可随时恢复）。 */
  mutedMemoryFilenames: mutedMemoryFilenamesSchema.optional(),
});
export type SessionConfigState = z.infer<typeof sessionConfigStateSchema>;

export const sessionModelTransitionSchema = z.object({
  eventId: z.string().min(1),
  origin: z.literal("registryFallback"),
  from: z.object({
    provider: z.string(),
    model: z.string(),
  }),
  to: z.object({
    provider: z.string(),
    model: z.string(),
  }),
});
export type SessionModelTransition = z.infer<typeof sessionModelTransitionSchema>;
