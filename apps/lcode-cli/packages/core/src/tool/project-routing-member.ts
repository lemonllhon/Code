import { posix, win32 } from "node:path";
import { replaceRemoteWorkspaceIdentityPath, type ProjectContextSnapshot } from "@lcode/shared";
import { extractApplyPatchPaths } from "./handlers/apply-patch-parser.js";

export const PROJECT_NATIVE_TOOLS = new Set([
  "Read",
  "Outline",
  "Present",
  "LSP",
  "Write",
  "Edit",
  "ApplyPatch",
  "Glob",
  "Grep",
  "Bash",
  "BashBatch",
  "Git",
]);

export const projectPathApi = (path: string) =>
  /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? win32 : posix;

export const projectEnvironmentKey = (member: { workspaceIdentity?: string }) =>
  member.workspaceIdentity
    ? replaceRemoteWorkspaceIdentityPath(member.workspaceIdentity, "/")
    : "local";

export function normalizeLocalPosixAlias(targetPath: string, isLocal = true): string {
  if (!isLocal || process.platform !== "darwin") return targetPath;
  return targetPath.normalize("NFC").replace(/^\/(var|tmp|etc)(?=\/|$)/u, "/private/$1");
}

export function resolvePathWithinWorkspace(
  workspacePath: string,
  filePath: string,
): string | undefined {
  const pathApi = projectPathApi(workspacePath);
  const abs = pathApi.isAbsolute(filePath)
    ? pathApi.normalize(filePath)
    : pathApi.resolve(workspacePath, filePath);
  const rel = pathApi.relative(
    normalizeLocalPosixAlias(workspacePath),
    normalizeLocalPosixAlias(abs),
  );
  return rel === "" ||
    (!pathApi.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${pathApi.sep}`))
    ? abs
    : undefined;
}

export function selectProjectToolMember(
  snapshot: ProjectContextSnapshot,
  input: Record<string, unknown>,
) {
  const firstFile =
    Array.isArray(input.files) && input.files[0] && typeof input.files[0] === "object"
      ? (input.files[0] as Record<string, unknown>)
      : undefined;
  const explicit = input.projectMemberId ?? firstFile?.projectMemberId;
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== "string") throw new Error("projectMemberId must be a member ID");
    const member = snapshot.members.find((candidate) => candidate.memberId === explicit);
    if (!member) throw new Error("Target folder is outside the accepted project scope");
    return member;
  }
  const firstPatchPath =
    typeof input.patch === "string" ? extractApplyPatchPaths(input.patch)[0] : undefined;
  const path = [input.file_path, input.path, input.cwd, firstFile?.file_path, firstPatchPath].find(
    (value) => typeof value === "string",
  ) as string | undefined;
  if (path && projectPathApi(path).isAbsolute(path)) {
    const matches = snapshot.members.filter((member) => {
      const api = projectPathApi(member.workspacePath);
      if (api !== projectPathApi(path)) return false;
      const isLocal = projectEnvironmentKey(member) === "local";
      const memberRoot = normalizeLocalPosixAlias(member.workspacePath, isLocal);
      const targetPath = normalizeLocalPosixAlias(path, isLocal);
      const child = api.relative(memberRoot, targetPath);
      return !api.isAbsolute(child) && child !== ".." && !child.startsWith(`..${api.sep}`);
    });
    if (new Set(matches.map(projectEnvironmentKey)).size > 1)
      throw new Error("Ambiguous target path on multiple devices; specify projectMemberId");
    if (matches.length)
      return matches.sort((a, b) => b.workspacePath.length - a.workspacePath.length)[0]!;
  }
  const primary = snapshot.members.find(
    (member) =>
      member.workspacePath === snapshot.execution.workspacePath &&
      (member.workspaceIdentity ?? "") === (snapshot.execution.workspaceIdentity ?? ""),
  );
  if (!primary) throw new Error("Accepted primary folder is unavailable");
  return primary;
}
