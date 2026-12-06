// ============================================================
// Dynamic Workflow Seed Evidence — bounded read-only parent handoff
// ============================================================

/** 种子中最多附带的文件观察条目数，避免膨胀 actor 系统上下文与 run-launched 事件。 */
export const WORKFLOW_SEED_MAX_FILES = 12;
/** 种子摘要最大字符数。 */
export const WORKFLOW_SEED_MAX_SUMMARY_CHARS = 2_000;
/** 单个文件只读摘录最大字符数。 */
export const WORKFLOW_SEED_MAX_EXCERPT_CHARS = 800;
/** 整个种子序列化后的总字符预算。 */
export const WORKFLOW_SEED_MAX_TOTAL_CHARS = 16_000;

export interface WorkflowSeedEvidenceFile {
  file_path: string;
  source: "parent_read" | "subagent_observed";
  offset?: number;
  limit?: number;
  revisionId?: string;
  modified?: boolean;
  excerpt?: string;
  excerptTruncated?: boolean;
}

/**
 * 父会话（或前序普通子代理）交给动态工作流的有界只读背景种子。
 * 绝不授予子 actor 编辑新鲜度（不写入子 readFileState）；子 actor 修改任何文件前仍需自行 Read。
 */
export interface WorkflowSeedEvidence {
  summary?: string;
  files: readonly WorkflowSeedEvidenceFile[];
  workspaceIdentity?: string;
  generatedAt: string;
}
