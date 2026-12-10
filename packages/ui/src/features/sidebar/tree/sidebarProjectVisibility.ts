import {
  sidebarEntryKey,
  type LCodeTaskMeta,
  type ProjectDefinition,
  type SidebarEntryRef,
} from "@lcode/shared";
import type { SidebarWorktreeEntry } from "@/features/sidebar/hooks/useSidebarWorktrees.js";
import { isTaskInSidebarBinding } from "@/features/worktree/model/worktreeSidebar.js";
import {
  executionSetProjectOwner,
  scopeKey,
  taskProjectOwner,
  treeProjectOwner,
  treeRef,
  type SidebarProjectOwner,
} from "./sidebarReferences.js";

export function createSidebarProjectVisibility(
  definitions: readonly ProjectDefinition[],
  trees: readonly SidebarWorktreeEntry[],
) {
  const activeScopes = new Set<string>();
  const inactiveScopes = new Set<string>();
  const inactiveOwners = new Set<string>();
  const ownerKey = (owner: SidebarProjectOwner) => sidebarEntryKey({ ...owner, kind: "project" });
  for (const project of definitions) {
    const owner = {
      workspacePath: project.primaryFolderPath,
      workspaceIdentity: project.workspaceIdentity,
      localProjectId: project.id,
    };
    if (project.archivedAt || project.sidebarHiddenAt) {
      inactiveScopes.add(scopeKey(owner));
      inactiveOwners.add(ownerKey(owner));
    } else activeScopes.add(scopeKey(owner));
  }
  const isScopeActive = (scope: SidebarProjectOwner) => {
    const key = scopeKey(scope);
    return activeScopes.has(key) || !inactiveScopes.has(key);
  };
  // 同路径的组合共用查询范围；活动范围内仍须按真实项目 owner 过滤导航。
  const isOwnerActive = (owner: SidebarProjectOwner) =>
    isScopeActive(owner) && !inactiveOwners.has(ownerKey(owner));
  const inactiveTrees = trees.filter((tree) => !isOwnerActive(treeProjectOwner(tree)));
  const inactiveTreeKeys = new Set(inactiveTrees.map((tree) => sidebarEntryKey(treeRef(tree))));
  const isEntryActive = (ref: SidebarEntryRef) => {
    switch (ref.kind) {
      case "project":
        return isOwnerActive(ref);
      case "executionSet":
        return isOwnerActive(executionSetProjectOwner(ref));
      case "worktree":
        return isScopeActive(ref.origin) && !inactiveTreeKeys.has(sidebarEntryKey(ref));
      case "task":
        return isScopeActive(ref.workspace);
    }
  };
  const isTaskActive = (task: LCodeTaskMeta) => {
    if (!inactiveOwners.size) return true;
    const owner = taskProjectOwner(task);
    if (owner.localProjectId || task.executionSetRef) return isOwnerActive(owner);
    // 旧工作树会话缺少组合信息时，以已解析的 binding 归属为准。
    const tree = trees.find(({ binding }) => isTaskInSidebarBinding(task, binding));
    return isOwnerActive(tree ? treeProjectOwner(tree) : owner);
  };
  return {
    isScopeActive,
    isEntryActive,
    isTaskActive,
    inactiveBindings: inactiveTrees.map((tree) => tree.binding),
  };
}
