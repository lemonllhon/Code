import type { WorktreeBinding } from "@lcode/services";
import { replaceRemoteWorkspaceIdentityPath } from "@lcode/shared";
import { joinFilePath } from "@/shared/lib/path.js";

export function resolveWorktreeFileTarget<
  T extends { workspacePath: string; workspaceIdentity?: string; revealPath?: string },
>(target: T, binding?: WorktreeBinding): T {
  if (
    !binding ||
    (target.workspaceIdentity?.trim() || "") !== (binding.originalWorkspaceIdentity?.trim() || "")
  )
    return target;
  const normal = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
  const relative = (path: string, base = binding.repositoryRoot) => {
    const root = normal(base);
    const value = normal(path);
    const comparableRoot = /^[A-Za-z]:/.test(root) ? root.toLowerCase() : root;
    const comparableValue = /^[A-Za-z]:/.test(root) ? value.toLowerCase() : value;
    if (comparableValue !== comparableRoot && !comparableValue.startsWith(`${comparableRoot}/`))
      return null;
    const suffix = value.slice(root.length).replace(/^\//, "");
    return suffix.split("/").some((segment) => segment === ".." || segment === ".") ? null : suffix;
  };
  // checkout 可放在仓库内部；先识别执行目录，避免侧栏重复解析时把同一相对后缀再次拼接。
  if (relative(target.workspacePath, binding.checkoutPath) !== null) return target;
  const suffix = relative(target.workspacePath);
  if (suffix === null) return target;
  const mapPath = (path?: string) => {
    if (!path) return path;
    if (relative(path, binding.checkoutPath) !== null) return path;
    const child = relative(path);
    return child === null ? path : joinFilePath(binding.checkoutPath, child);
  };
  const workspacePath = joinFilePath(binding.checkoutPath, suffix);
  const workspaceIdentity = binding.workspaceIdentity
    ? (replaceRemoteWorkspaceIdentityPath(binding.workspaceIdentity, workspacePath) ??
      binding.workspaceIdentity)
    : undefined;
  return { ...target, workspacePath, workspaceIdentity, revealPath: mapPath(target.revealPath) };
}
