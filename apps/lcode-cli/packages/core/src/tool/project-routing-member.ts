import { posix, win32 } from "node:path";
import {
  replaceRemoteWorkspaceIdentityPath,
  type ProjectContextSnapshot,
} from "@lcode/shared";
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
  const path = [
    input.file_path,
    input.path,
    input.cwd,
    firstFile?.file_path,
    firstPatchPath,
  ].find((value) => typeof value === "string") as string | undefined;
  if (path && projectPathApi(path).isAbsolute(path)) {
    const matches = snapshot.members.filter((member) => {
      const api = projectPathApi(member.workspacePath);
      if (api !== projectPathApi(path)) return false;
      const child = api.relative(member.workspacePath, path);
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
