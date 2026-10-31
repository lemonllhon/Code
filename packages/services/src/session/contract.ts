/** 会话迁移通过已有 TaskService 门面访问，持久化仍属于 CLI session owner。 */
// 候选保留来源项目与根目录；迁移通过项目 owner 复用/创建目标，结果返回目标 identity 与项目投影。
export type { ILCodeTaskService } from "./lcodeTaskService.js";
export type { SessionImportScan, SessionImportRequest } from "@lcode/shared";

export interface SessionImportTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  project?: import("@lcode/shared").ProjectDefinition;
}
