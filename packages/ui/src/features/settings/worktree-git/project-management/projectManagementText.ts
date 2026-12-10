import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

const messages = {
  introduction: [
    "查看项目目录、会话活动和侧栏状态。",
    "View project folders, session activity, and sidebar status.",
  ],
  create: ["新建项目", "New project"],
  search: ["搜索项目、目录或设备", "Search projects, folders, or devices"],
  filter: ["项目状态", "Project status"],
  source: ["项目来源", "Project source"],
  sort: ["排序", "Sort"],
  all: ["全部项目", "All projects"],
  anySource: ["所有来源", "All sources"],
  active: ["活动", "Active"],
  hidden: ["侧栏已隐藏", "Hidden from sidebar"],
  archived: ["已归档", "Archived"],
  review: ["待复核", "Needs review"],
  local: ["本机", "Local"],
  remote: ["远程", "Remote"],
  mixed: ["混合", "Mixed"],
  combination: ["项目组合", "Project combination"],
  offline: ["离线", "Offline"],
  name: ["按名称", "Name"],
  activity: ["最近活动", "Last active"],
  sessions: ["会话数", "Sessions"],
  selectAll: ["选择当前列表", "Select visible projects"],
  select: ["选择项目", "Select project"],
  selected: ["已选择", "Selected"],
  more: ["显示更多", "Show more"],
  empty: ["没有匹配的项目", "No matching projects"],
  retry: ["重试", "Retry"],
  loading: ["正在加载项目", "Loading projects"],
  loadFailed: ["无法读取项目列表", "Could not load projects"],
  actions: ["项目操作", "Project actions"],
  edit: ["编辑项目", "Edit project"],
  worktrees: ["工作树和工作集", "Worktrees and worksets"],
  folders: ["查看项目目录", "View project folders"],
  additionalFolders: ["更多目录", "More folders"],
  archive: ["归档", "Archive"],
  restore: ["恢复", "Restore"],
  delete: ["永久删除", "Delete permanently"],
  deleteProject: ["永久删除项目…", "Delete project permanently…"],
  hide: ["从侧栏隐藏", "Hide from sidebar"],
  show: ["在侧栏显示", "Show in sidebar"],
  missing: ["主目录缺失", "Primary folder is missing"],
  idle: ["超过 90 天无活动", "No activity for over 90 days"],
  cancel: ["取消", "Cancel"],
  close: ["关闭", "Close"],
  processing: ["正在更新项目", "Updating projects"],
  archiveNote: [
    "归档会将项目移到已归档列表。现有会话、目录、工作树和工作集均会保留。",
    "Archiving moves projects to the archived list and keeps their sessions, folders, worktrees, and worksets.",
  ],
  restoreNote: [
    "恢复后可继续从原项目访问其会话和目录。",
    "Restored projects retain access to their original sessions and folders.",
  ],
  deleteNote: [
    "永久删除所列项目及其所属会话，无法恢复。源目录和文件会保留。",
    "Permanently delete the listed projects and the chats they own. This cannot be undone. Source folders and files are kept.",
  ],
  deleteOfflineNote: [
    "连接不到原远程工作区时，只移除当前 LCode 的项目记录。",
    "If the original remote workspace is unreachable, only its project records in this LCode configuration are removed.",
  ],
  deleteLocalMixedNote: [
    "以本机为主目录的混合基础项目会保留该目录的本机会话。",
    "Mixed base projects with a local primary folder keep the local chats for that folder.",
  ],
  offlineRemoved: [
    "已移除离线项目的 LCode 记录。远端会话清理未能确认",
    "Removed LCode records for offline projects. Remote chat cleanup was unconfirmed",
  ],
  deleteFailed: [
    "以下项目未能完成删除，可重试所列项目。",
    "These projects could not be deleted. Retry to delete the listed projects.",
  ],
  failed: [
    "以下项目更新失败，可重试所列项目。",
    "These projects could not be updated. Retry to update the listed projects.",
  ],
  hideFailed: ["未能更新侧栏显示", "Could not update sidebar visibility"],
  unknownActivity: ["活动不可用", "Activity unavailable"],
  neverActive: ["暂无活动", "No activity yet"],
  projectCount: ["项目", "Projects"],
} as const;

export function useProjectManagementText() {
  const { locale } = useLCodeIntl();
  return (key: keyof typeof messages) => messages[key][locale.startsWith("zh") ? 0 : 1];
}
