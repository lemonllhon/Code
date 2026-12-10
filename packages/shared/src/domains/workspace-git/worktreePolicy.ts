import { z } from "zod";
import type { AppSettings } from "../../protocol/ipc/protocol.js";
import { sessionDefaultsShape } from "../session/sessionDefaults.js";

export const sessionExecutionModeSchema = z.enum(["local", "worktree"]);
export type SessionExecutionMode = z.infer<typeof sessionExecutionModeSchema>;
export const draftExecutionLocationSchema = z.enum(["local", "worktree", "executionSet"]);
export type DraftExecutionLocation = z.infer<typeof draftExecutionLocationSchema>;
export const sessionExecutionPrioritySchema = z
  .array(draftExecutionLocationSchema)
  .length(draftExecutionLocationSchema.options.length)
  .refine((order) => new Set(order).size === order.length, "Execution locations must be unique");
const projectSessionExecutionPreferenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("inherit") }),
  z.strictObject({ kind: z.literal("priority"), order: sessionExecutionPrioritySchema }),
  z.strictObject({ kind: z.literal("fixed"), mode: draftExecutionLocationSchema }),
]);
export type ProjectSessionExecutionPreference = z.infer<
  typeof projectSessionExecutionPreferenceSchema
>;
type EffectiveSessionExecutionPreference =
  | { kind: "legacy"; mode: SessionExecutionMode }
  | { kind: "priority"; order: readonly DraftExecutionLocation[] }
  | { kind: "fixed"; mode: DraftExecutionLocation };
export type DraftExecutionAvailability = "ready" | "unavailable" | "loading" | "error";

export function resolveSessionExecutionPreference(
  settings: Pick<
    AppSettings,
    | "defaultSessionExecutionMode"
    | "defaultSessionExecutionPriority"
    | "projectExecutionPreferences"
  >,
  scope?: { workspacePath: string; workspaceIdentity?: string },
) {
  const project = scope
    ? settings.projectExecutionPreferences?.[scope.workspaceIdentity?.trim() || scope.workspacePath]
    : undefined;
  const globalMode = settings.defaultSessionExecutionMode ?? "local";
  const globalPriority = settings.defaultSessionExecutionPriority ?? [
    globalMode,
    ...draftExecutionLocationSchema.options.filter((mode) => mode !== globalMode),
  ];
  const legacyMode = project?.executionMode;
  const projectPreference: ProjectSessionExecutionPreference =
    project?.executionPreference ??
    (legacyMode && legacyMode !== "inherit"
      ? { kind: "fixed", mode: legacyMode }
      : { kind: "inherit" });
  // 未编辑过的新旧设置共存。显式继承要覆盖旧项目的单选值。
  const effective: EffectiveSessionExecutionPreference =
    projectPreference.kind === "priority" ||
    (projectPreference.kind === "fixed" && project?.executionPreference)
      ? projectPreference
      : projectPreference.kind === "fixed"
        ? { kind: "legacy", mode: legacyMode === "worktree" ? "worktree" : "local" }
        : settings.defaultSessionExecutionPriority
          ? { kind: "priority", order: globalPriority }
          : { kind: "legacy", mode: globalMode };
  return { globalPriority, projectPreference, effective };
}

export function resolveDraftExecutionDefault(
  preference: EffectiveSessionExecutionPreference,
  availability: Record<"worktree" | "executionSet", DraftExecutionAvailability>,
): { mode: DraftExecutionLocation; status: DraftExecutionAvailability } {
  const statusFor = (mode: DraftExecutionLocation) =>
    mode === "local" ? ("ready" as const) : availability[mode];
  if (preference.kind === "legacy") return { mode: preference.mode, status: "ready" };
  if (preference.kind === "fixed")
    return { mode: preference.mode, status: statusFor(preference.mode) };
  for (const mode of preference.order) {
    const status = statusFor(mode);
    if (status !== "unavailable") return { mode, status };
  }
  return { mode: "local", status: "ready" };
}
/**
 * 工作树执行的环境策略。inherit 由已持久化/项目策略决定；managed 才是显式托管请求；
 * local 明确沿用 Host 本机环境。旧 Host/旧记录缺省该字段，不得据此隐式升级。
 */
export const runtimeEnvironmentPolicySchema = z.enum(["inherit", "managed", "local"]);
export type RuntimeEnvironmentPolicy = z.infer<typeof runtimeEnvironmentPolicySchema>;
export const inheritedBooleanSchema = z.enum(["inherit", "enabled", "disabled"]);
export const gitCommitReviewModeSchema = z.enum(["off", "draft", "draft-and-review"]);
export type GitCommitReviewMode = z.infer<typeof gitCommitReviewModeSchema>;
export const projectExecutionPreferenceSchema = z
  .object({
    ...sessionDefaultsShape,
    executionMode: z.enum(["inherit", "local", "worktree"]).optional(),
    executionPreference: projectSessionExecutionPreferenceSchema.optional(),
    environmentPolicy: runtimeEnvironmentPolicySchema.optional(),
    gitCommitReviewMode: z.enum(["inherit", ...gitCommitReviewModeSchema.options]).optional(),
    // 旧两项仅用于兼容读取；显式统一模式（含 inherit）优先。
    autoGenerateGitCommitMessage: inheritedBooleanSchema.optional(),
    autoOpenGitCommitReview: inheritedBooleanSchema.optional(),
    setupCommands: z.array(z.string().trim().min(1)).optional(),
    copyIgnoredPaths: z.array(z.string().trim().min(1)).optional(),
    validationCommands: z.array(z.string().trim().min(1)).optional(),
  })
  .strict();
export const projectExecutionPreferencesSchema = z.record(
  z.string().trim().min(1),
  projectExecutionPreferenceSchema,
);
export type ProjectExecutionPreference = z.infer<typeof projectExecutionPreferenceSchema>;
type PolicySource = "global" | "project" | "session";

type ReviewSettings = Pick<
  AppSettings,
  "gitCommitReviewMode" | "autoGenerateGitCommitMessage" | "autoOpenGitCommitReview"
>;

function reviewModeFromLegacy(generation: boolean, opening: boolean): GitCommitReviewMode {
  return !generation ? "off" : opening ? "draft-and-review" : "draft";
}

export function resolveGlobalGitCommitReviewMode(settings: ReviewSettings): GitCommitReviewMode {
  return (
    settings.gitCommitReviewMode ??
    reviewModeFromLegacy(
      settings.autoGenerateGitCommitMessage === true,
      settings.autoOpenGitCommitReview !== false,
    )
  );
}

export function resolveProjectExecutionPolicy(
  settings: Pick<
    AppSettings,
    | "defaultSessionExecutionMode"
    | "projectExecutionPreferences"
    | "gitCommitReviewMode"
    | "autoGenerateGitCommitMessage"
    | "autoOpenGitCommitReview"
  >,
  scope: { workspacePath: string; workspaceIdentity?: string },
  intentMode?: SessionExecutionMode,
) {
  const key = scope.workspaceIdentity?.trim() || scope.workspacePath;
  const project = settings.projectExecutionPreferences?.[key];
  const mode = project?.executionMode;
  const generation = project?.autoGenerateGitCommitMessage;
  const review = project?.autoOpenGitCommitReview;
  const globalReviewMode = resolveGlobalGitCommitReviewMode(settings);
  // 旧全局生成关闭时仍可能默认打开审核；项目只覆盖生成时须先分别继承旧值，再归并模式。
  // 项目选择统一模式后（包括 inherit），旧字段不再参与解析，避免被合并保存的历史值反向覆盖。
  const gitCommitReviewPreference =
    project?.gitCommitReviewMode ??
    ((generation && generation !== "inherit") || (review && review !== "inherit")
      ? reviewModeFromLegacy(
          generation && generation !== "inherit"
            ? generation === "enabled"
            : settings.gitCommitReviewMode !== undefined
              ? globalReviewMode !== "off"
              : settings.autoGenerateGitCommitMessage === true,
          review && review !== "inherit"
            ? review === "enabled"
            : settings.gitCommitReviewMode !== undefined
              ? globalReviewMode === "draft-and-review"
              : settings.autoOpenGitCommitReview !== false,
        )
      : "inherit");
  const sources: Record<"executionMode" | "gitCommitReviewMode", PolicySource> = {
    executionMode: intentMode ? "session" : mode && mode !== "inherit" ? "project" : "global",
    gitCommitReviewMode: gitCommitReviewPreference === "inherit" ? "global" : "project",
  };
  return {
    executionMode:
      intentMode ??
      (mode && mode !== "inherit" ? mode : (settings.defaultSessionExecutionMode ?? "local")),
    gitCommitReviewMode:
      gitCommitReviewPreference === "inherit" ? globalReviewMode : gitCommitReviewPreference,
    gitCommitReviewPreference,
    // 默认放行仍由 Host 能力决定；inherit 不能把旧本机会话隐式升级为托管。
    environmentPreference: project?.environmentPolicy ?? "inherit",
    environmentPolicy:
      project?.environmentPolicy === "managed" ? ("managed" as const) : ("local" as const),
    sources,
    setupCommands: project?.setupCommands ?? [],
    setupCommandsConfigured: project?.setupCommands !== undefined,
    copyIgnoredPaths: project?.copyIgnoredPaths ?? [],
    validationCommands: project?.validationCommands ?? [],
  };
}
