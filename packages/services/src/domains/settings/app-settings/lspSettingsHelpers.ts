import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  lspDisabledServersSchema,
  lspServerSchema,
  projectMemberWorkspaceIdentity,
  type AppSettings,
} from "@lcode/shared";

export const userLspConfigSchema = z.strictObject({
  enabled: z.boolean(),
  trustedRoots: z.array(z.string().refine(isAbsolute)).max(512),
  disabledServers: lspDisabledServersSchema.optional(),
  servers: z.array(lspServerSchema).max(64).optional(),
});

export type UserLspConfig = z.infer<typeof userLspConfigSchema>;

export function readLsp(document: Record<string, unknown>): UserLspConfig {
  if (document.lsp === undefined) return { enabled: false, trustedRoots: [] };
  // 校验后仍使用原对象，避免 schema 的字符串规范化改写用户的显式服务器定义。
  if (!userLspConfigSchema.safeParse(document.lsp).success) {
    throw new Error("Invalid user LSP configuration");
  }
  return document.lsp as UserLspConfig;
}

export const pathKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

export async function matchingRoots(roots: string[], root: string) {
  const canonical = pathKey(root);
  return Promise.all(
    roots.map(async (entry) => {
      if (pathKey(entry) === canonical) return true;
      const resolved = await realpath(entry).catch(() => undefined);
      return resolved !== undefined && pathKey(resolved) === canonical;
    }),
  );
}

export function localWorkspaceKeys(settings: AppSettings) {
  const paths = new Set(settings.recentProjects.map(pathKey));
  for (const entry of settings.lastWorkspaceSession ?? []) {
    if (entry.kind === "local") paths.add(pathKey(entry.workspacePath));
  }
  // 组合的非主目录不一定有单独的标签；不能从来源目录数量推断远端或停用成员的资格。
  const projects: readonly import("@lcode/shared").ProjectDefinition[] =
    settings.projectDefinitions?.projects ?? settings.localProjects;
  for (const project of projects) {
    if (project.archivedAt) continue;
    if (!project.members) {
      if (!project.workspaceIdentity?.trim()) {
        for (const path of project.sourceFolderPaths) paths.add(pathKey(path));
      }
      continue;
    }
    for (const member of project.members) {
      if (
        (member.enabled || member.id === project.primaryMemberId) &&
        !projectMemberWorkspaceIdentity(member, project.workspaceIdentity)?.trim()
      ) {
        paths.add(pathKey(member.path));
      }
    }
  }
  return paths;
}

export function serverRevision(config: UserLspConfig) {
  return createHash("sha256")
    .update(JSON.stringify(config.servers ?? null))
    .digest("hex");
}

export function automaticRust(config: UserLspConfig) {
  return config.enabled && !config.servers && !config.disabledServers?.includes("rust-analyzer");
}
