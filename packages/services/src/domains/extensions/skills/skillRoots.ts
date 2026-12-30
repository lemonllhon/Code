import { join } from "node:path";
import { resolveCliDataBaseDir } from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";

export function getWorkspaceLcodeSkillRoot(workspacePath: string): string {
  return join(workspacePath, ".lcode", "skills");
}

export function getWorkspaceAgentsSkillRoot(workspacePath: string): string {
  return join(workspacePath, ".agents", "skills");
}

// 用户目录必须动态解析，支持资料根切换。同步与导入曾绕过此规则，误读写旧主目录。
export function getUserLcodeSkillRoot(): string {
  return getWorkspaceLcodeSkillRoot(resolveCliDataBaseDir());
}

export function getUserAgentsSkillRoot(): string {
  return getWorkspaceAgentsSkillRoot(resolveCliDataBaseDir());
}
