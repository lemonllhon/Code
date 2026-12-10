import { replaceRemoteWorkspaceIdentityPath } from "@lcode/shared";
import type { SessionPreviewMember } from "@lcode/services";
import { joinFilePath } from "@/shared/lib/path.js";

interface PreviewPath {
  path: string;
  absolutePathCandidate?: string;
  workspaceIdentity?: string;
}
interface Resolution extends Partial<PreviewPath> {
  workspacePath?: string;
  error?: "sidePane.memberRemoved" | "sidePane.fileScopeUnknown";
}

function device(identity?: string) {
  return identity ? (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity) : "local";
}
export function resolveSessionPreviewPath(
  target: PreviewPath,
  members: readonly SessionPreviewMember[],
): Resolution {
  // Markdown 渲染会把部分前导斜杠解释成相对链接。原路径命中成员时保留其归属，
  // 包括已移除成员和多个成员都匹配的情况。
  const absolute = target.absolutePathCandidate
    ? matchPreviewMembers(target.absolutePathCandidate, target.workspaceIdentity, members)
    : undefined;
  return (
    absolute ??
    matchPreviewMembers(target.path, target.workspaceIdentity, members) ?? {
      error: "sidePane.fileScopeUnknown",
    }
  );
}

function matchPreviewMembers(
  rawPath: string,
  identity: string | undefined,
  members: readonly SessionPreviewMember[],
): Resolution | undefined {
  const unknown = { error: "sidePane.fileScopeUnknown" } as const;
  const path = rawPath.replaceAll("\\", "/");
  if (path.split("/").includes("..")) return unknown;
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(path);
  const key = windows ? path.toLowerCase() : path;
  const targetDevice = device(identity);
  let depth = -1;
  let matches: Array<{ member: SessionPreviewMember; path: string }> = [];
  for (const member of members) {
    if (device(member.workspaceIdentity) !== targetDevice) continue;
    for (const root of [member.workspacePath, member.sourcePath]) {
      const prefix = root.replaceAll("\\", "/").replace(/\/+$/, "");
      const base = windows ? prefix.toLowerCase() : prefix;
      if (prefix.length < depth || (key !== base && !key.startsWith(base + "/"))) continue;
      if (prefix.length > depth) matches = [];
      depth = prefix.length;
      matches.push({
        member,
        path: joinFilePath(member.workspacePath, path.slice(depth).replace(/^\/+/, "")),
      });
    }
  }
  if (!matches.length) return;
  const active = matches.filter((match) => match.member.active);
  if (!active.length) return { error: "sidePane.memberRemoved" };
  // 源目录可被多代工作树复用，只有目标唯一时才打开，不能按文件名推测历史链接。
  const choice = active[0]!;
  if (matches.some((match) => match.path !== choice.path)) return unknown;
  return {
    path: choice.path,
    workspacePath: choice.member.workspacePath,
    workspaceIdentity: choice.member.workspaceIdentity,
  };
}
