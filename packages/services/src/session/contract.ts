/** 会话迁移通过已有 TaskService 门面访问，持久化仍属于 CLI session owner。 */
// Codex 候选保留独立来源项目及全部根目录；导入仍按每条会话 cwd 定位目标。
export type { ILCodeTaskService } from "./lcodeTaskService.js";
export type { SessionImportScan, SessionImportRequest } from "@lcode/shared";
