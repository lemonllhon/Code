import type { TaskOrchestration } from "@lcode/shared/lcode-protocol-v4";
import {
  readDraft,
  scopeKey,
  importOrchestrationDraft,
} from "@/features/composer/orchestration/orchestrationDraft.js";

// 工作树的执行目录可能不同，草稿必须与输入框使用相同的工作区身份。
export function draftImporter(path: string, identity: string | undefined, sessionId: string) {
  const key = scopeKey(path, identity, sessionId);
  return (plan: TaskOrchestration, replace = false) => {
    if (!replace && readDraft(key).plan.stages.length) return false;
    importOrchestrationDraft(path, identity, sessionId, plan);
    return true;
  };
}
