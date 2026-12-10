import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { ProjectMember } from "@lcode/shared";
const labels = {
  connectionChanged: [
    "来源连接已变化，请重新选择目录。",
    "The source connection changed. Choose the folder again.",
  ],
  title: ["编辑项目", "Edit project"],
  name: ["项目名称", "Project name"],
  folders: ["源文件夹", "Source folders"],
  add: ["添加目录", "Add folder"],
  gitRepository: ["Git 仓库", "Git repository"],
  setPrimary: ["设为主文件夹", "Set as primary"],
  reorder: ["拖拽排序（也可按空格和方向键）", "Reorder (or use Space and arrow keys)"],
  move: ["调整顺序", "Change order"],
  memberTreeChoose: ["选择工作树或基线", "Choose worktree or base"],
  reuseMemberTree: ["复用已有工作树", "Reuse existing worktree"],
  memberTreeBase: ["从分支新建工作树", "Create worktree from branch"],
  memberTreeBranch: ["新分支名（可选）", "New branch name (optional)"],
  memberTreeBranchInvalid: ["请输入有效的 Git 分支名。", "Enter a valid Git branch name."],
  memberTreeHead: ["当前分支 HEAD", "Current branch HEAD"],
  memberTreeDefault: ["恢复默认", "Use default"],
  memberTreeWorkset: ["工作集", "Workset"],
  memberTreeShared: [
    "复用会共享工作树里的文件和未提交修改。",
    "Reusing shares files and uncommitted changes.",
  ],
  primaryFirstHint: ["主要目录始终排在第一行", "The primary folder stays first"],
  identityHint: [
    "此目录关联项目历史身份，不能在普通编辑中移除。可将其它目录设为主要。",
    "This folder anchors the project's history. Keep it here; another folder can be primary.",
  ],
  addHint: ["添加源目录，开始配置项目", "Add source folders to configure this project"],
  folderHint: [
    "多目录协作 · 拖拽排序 · 移除不删文件 · 保存后生效",
    "Multiple folders · Drag to reorder · Files are kept · Save to apply",
  ],
  folderHintFull: [
    "可关联仓库和普通目录；主要目录默认执行，其余可拖拽排序。移除或取消不删文件。保存仅影响后续输入，已接受的输入及已有工作树、工作集保留原范围。",
    "Combine repositories and other folders. The primary folder is the default execution directory; drag others to reorder. Removing a folder or cancelling keeps its files. Saving applies to future inputs. Accepted inputs, existing worktrees and collaboration sets retain their scope.",
  ],
  chooseFolder: ["选择此目录", "Choose this folder"],
  fromProject: ["从已有项目选择", "From projects"],
  existingProjectPicker: ["已有项目选择", "Existing projects"],
  existingProjectPickerHint: ["选择要添加的源文件夹", "Choose a source folder to add"],
  back: ["返回", "Back"],
  combinationWith: ["以此项目为主项目创建组合", "Create a combination using this main project"],
  createCombination: ["创建项目组合", "Create project combination"],
  noAvailableFolders: ["没有可选择的其它项目目录", "No other project folders available"],
  primary: ["主要", "Primary"],
  primaryHint: [
    "主目录是历史会话的身份锚点，不能在普通编辑中移除。",
    "The primary folder anchors existing chats and cannot be removed here.",
  ],
  frontend: ["前端", "Frontend"],
  backend: ["后端", "Backend"],
  shared: ["公共协议", "Shared"],
  test: ["测试", "Tests"],
  docs: ["文档", "Docs"],
  unspecified: ["未设置", "Not set"],
  purpose: ["用途和说明", "Purpose"],
  purposeEmpty: ["点击填写用途和说明", "Click to add a purpose"],
  purposeEditHint: ["点击编辑用途和说明", "Click to edit the purpose and description"],
  purposePlaceholder: [
    "例如：前端页面与交互，或后端接口与数据存储。",
    "For example: frontend pages and interactions, or backend APIs and storage.",
  ],
  defaultMember: ["默认参与", "Include by default"],
  included: ["参与", "Included"],
  excluded: ["不参与", "Excluded"],
  local: ["本地", "Local"],
  remote: ["远程", "Remote"],
  disconnected: ["尚未连接，已保留目录配置", "Disconnected; saved folders are retained"],
  checking: ["检查目录…", "Checking folder…"],
  ready: ["目录可用", "Folder available"],
  remove: ["移除目录", "Remove folder"],
  saved: ["项目已保存", "Project saved"],
  failed: ["项目保存失败，草稿已保留", "Could not save project. Draft retained"],
  duplicate: ["该目录已在项目中", "This folder is already included"],
  limit: ["每个项目最多 20 个目录", "A project supports up to 20 folders"],
  noSelection: ["至少保留一个默认参与的目录", "Include at least one folder in new chats"],
  missing: [
    "项目已被移除，请关闭后重新选择。草稿仍保留。",
    "This project was removed. Your draft is retained; close and choose a project again.",
  ],
  targetMissing: [
    "此项目已不可用，请从侧栏重新选择。",
    "This project is no longer available. Choose it again from the sidebar.",
  ],
  unavailable: [
    "此 Host 尚不支持项目编辑，请更新对应 Host 后重试。",
    "This Host does not support project editing yet. Update the Host and retry.",
  ],
  latest: ["最新项目", "Latest project"],
  editExisting: ["放弃草稿并编辑已有项目", "Discard draft and edit existing project"],
  reload: ["重新读取此项目", "Reload this project"],
  affected: ["目录", "folders"],
} as const;
export function useProjectEditorText() {
  const { locale } = useLCodeIntl();
  return (key: keyof typeof labels) => labels[key][locale === "zh-CN" ? 0 : 1];
}

export const PROJECT_PRESET_ROLES = ["frontend", "backend", "shared", "test", "docs"] as const;
function isPresetProjectRole(role: string): role is (typeof PROJECT_PRESET_ROLES)[number] {
  return PROJECT_PRESET_ROLES.some((preset) => preset === role);
}
export function useProjectRoleText() {
  const text = useProjectEditorText();
  return (role: string) =>
    isPresetProjectRole(role)
      ? text(role)
      : !role || role === "custom"
        ? text("unspecified")
        : role;
}

/** 中文依据：旧用途名称和细节合并回填，不能只保留其中一项；新说明已经含前缀时不重复。 */
export function formatProjectMemberPurpose(
  member: Pick<ProjectMember, "role" | "description">,
  roleText: (role: string) => string,
): string {
  const description = member.description.trim();
  const role = member.role && member.role !== "custom" ? roleText(member.role) : "";
  if (!role || description === role || description.startsWith(`${role}\n`)) return description;
  return [role, description].filter(Boolean).join("\n");
}
