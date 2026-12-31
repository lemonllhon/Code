import {
  isWorkspaceExecutable,
  localWindowsPath,
  workspaceExecutableRequestSchema,
  type WorkspaceExecutableRequest,
  type WorkspaceExecutableResult,
} from "@lcode/shared";

export interface ExecutablePorts {
  platform: NodeJS.Platform;
  currentRoots(windowId: number): ReadonlySet<string> | undefined;
  worktreeOrigin(workspacePath: string): Promise<string | null>;
  realpath(path: string): Promise<string>;
  fileIdentity(path: string): Promise<string | null>;
  confirm(windowId: number, path: string): Promise<boolean>;
  launch(path: string): Promise<void>;
}

function registered(ports: ExecutablePorts, windowId: number, root: string) {
  const roots = ports.currentRoots(windowId);
  if (!roots?.size) return false;
  return [...roots].some((item) => localWindowsPath(item)?.toLowerCase() === root.toLowerCase());
}

async function inspect(
  ports: ExecutablePorts,
  windowId: number,
  request: WorkspaceExecutableRequest,
) {
  const root = localWindowsPath(request.workspacePath);
  const path = localWindowsPath(request.path);
  if (!root || !path || !ports.currentRoots(windowId)?.size) return null;
  // 窗口只登记本机项目；外置工作树须由同一用户资料的持久化绑定证明所属项目。
  const owner = registered(ports, windowId, root) ? root : await ports.worktreeOrigin(root);
  const project = owner && localWindowsPath(owner);
  if (!project || !registered(ports, windowId, project)) return null;
  const canonicalRoot = localWindowsPath(await ports.realpath(root));
  if (!canonicalRoot || canonicalRoot.toLowerCase() !== root.toLowerCase()) return null;
  const file = localWindowsPath(await ports.realpath(path));
  if (!file || !isWorkspaceExecutable(canonicalRoot, file)) return null;
  const identity = await ports.fileIdentity(file);
  return identity && registered(ports, windowId, project) ? { file, project, identity } : null;
}

export function createWorkspaceExecutableRunner(ports: ExecutablePorts) {
  const busy = new Set<number>();
  return async (windowId: number, payload: unknown): Promise<WorkspaceExecutableResult> => {
    const request = workspaceExecutableRequestSchema.safeParse(payload);
    if (ports.platform !== "win32" || !request.success) return "failed";
    if (busy.has(windowId)) return "canceled";
    busy.add(windowId);
    try {
      const target = await inspect(ports, windowId, request.data);
      if (!target) return "failed";
      if (!(await ports.confirm(windowId, target.file))) return "canceled";
      // 原生对话框打开期间可能重新编译、移除项目或重定向目录，旧确认不能用于新文件。
      const current = await inspect(ports, windowId, request.data);
      if (
        !current ||
        current.file !== target.file ||
        current.project !== target.project ||
        current.identity !== target.identity
      )
        return "failed";
      await ports.launch(current.file);
      return "started";
    } catch {
      return "failed";
    } finally {
      busy.delete(windowId);
    }
  };
}
