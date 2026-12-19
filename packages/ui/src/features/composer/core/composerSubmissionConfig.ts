import {
  resolveExecutionState,
  type ModelSelection,
  type PromptRunInstruction,
} from "@lcode/shared";
import {
  submissionModeSchema,
  type SubmissionMode,
  type TaskOrchestration,
} from "@lcode/shared/lcode-protocol-v4";
import type { ModelSelectionView } from "@lcode/services";
import { resolveModelSelectionSpeed, validateModelSelectionOptions } from "@lcode/provider";

export interface ComposerSubmissionConfig {
  orchestration?: TaskOrchestration;
  promptInstruction?: PromptRunInstruction;
  modelSelection: ModelSelection;
  mode: SubmissionMode;
  planEnabled: boolean;
}

/** 附件上传等异步准备后，不能把改选前冻结的权限重新写回当前任务。 */
export function isComposerPermissionSubmissionCurrent(
  submission: ComposerSubmissionConfig | null | undefined,
  current: ComposerSubmissionConfig | null,
): boolean {
  return Boolean(submission && current && submission.mode === current.mode);
}

/** 在点击提交的瞬间，把 Composer 意图冻结成本次 Submission 的执行配置。 */
export function createComposerSubmissionConfig(
  composer:
    | { mode?: string; planEnabled?: boolean; modelSelection?: ModelSelection }
    | null
    | undefined,
  view: ModelSelectionView | null,
): ComposerSubmissionConfig | null {
  // 只读子会话和未挂载 Composer 的 SessionPane 不提供草稿；这类场景没有可提交配置，
  // 不能因为渲染提交门禁而读取 undefined 并让整个会话区域崩溃。
  if (!composer) {
    return null;
  }
  // 速度能力变化时按目录正常默认冻结；与 Host 使用同一解析，不让隐藏的失效速度阻断发送。
  const selection =
    composer.modelSelection && view
      ? resolveModelSelectionSpeed(view, composer.modelSelection)
      : composer.modelSelection;
  const mode = submissionModeSchema.safeParse(composer.mode);
  const model =
    selection &&
    view?.providers
      .find((provider) => provider.providerId === selection.providerId)
      ?.models.find((candidate) => candidate.modelId === selection.modelId);
  if (!mode.success || !selection || !model || !validateModelSelectionOptions(model, selection).ok)
    return null;
  // 不读取 Session 或显示别名；复制所有选择叶子，防止 await 后用户切模改变本次请求。
  return Object.freeze({
    mode: mode.data === "plan" ? "build" : mode.data,
    planEnabled: resolveExecutionState(composer).planEnabled,
    modelSelection: Object.freeze({
      providerId: selection.providerId,
      modelId: selection.modelId,
      options: Object.freeze({ ...selection.options }),
    }),
  });
}
