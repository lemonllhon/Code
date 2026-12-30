// 扫描策略来自 @lcode/shared，供桌面端（本包）与 agent 端（@lcode/adapters）共享，
// 避免两端对“该进入哪些目录”产生分歧。这里转出，保持既有导入路径不变。
export {
  MAX_SKILL_SCAN_DEPTH,
  SKILL_FILE_NAME,
  SKILL_IGNORED_OS_METADATA_FILES,
  SKILL_SCAN_EXCLUDED_DIRECTORY_NAMES,
  isIgnoredOsMetadataEntry,
  shouldWalkSkillDirectoryEntry,
} from "@lcode/shared";
export { walkSkillMarkdownPaths } from "@lcode/shared/node";
