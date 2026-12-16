import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AgentDiagnostic, AgentScope, AgentSummary } from "@lcode/shared";
import { isolatedRoleName, resolveTeamRoles } from "@lcode/shared/specialist-role-presets";
import { parseSubagentMarkdown } from "./subagentMarkdown.js";
import type { AgentsStateFile } from "./subagentStateFile.js";
import {
  resolveUserSubagentRoot,
  resolveWorkspaceSubagentRoot,
  type SubagentStorageOptions,
} from "./subagentStorage.js";

export function parseSubagentFile(
  input: Parameters<typeof parseSubagentMarkdown>[0],
): ReturnType<typeof parseSubagentMarkdown> {
  const parsed = parseSubagentMarkdown(input);
  const isolated = isolatedRoleName(basename(input.path));
  if (!parsed.agent || isolated === undefined) return parsed;
  if (isolated !== parsed.agent.name.toLowerCase()) {
    return {
      diagnostic: {
        code: "agent_name_mismatch",
        message: "Isolated role name must match the filename",
        path: input.path,
      },
    };
  }
  return { agent: { ...parsed.agent, isolated: true } };
}

export async function discoverFileAgents(params: {
  runtimeState?: AgentsStateFile;
  workspaceIdentity?: string;
  diagnostics: AgentDiagnostic[];
  includeUserAgents: boolean;
  includeWorkspaceAgents: boolean;
  storageOptions?: SubagentStorageOptions;
  workspacePath: string;
}) {
  const roots: Array<{ scope: AgentScope; rootPath: string }> = [];
  if (params.includeUserAgents) {
    roots.push({
      scope: "user",
      rootPath: await resolveUserSubagentRoot(params.storageOptions),
    });
  }
  if (params.includeWorkspaceAgents) {
    roots.push({
      scope: "workspace",
      rootPath: resolveWorkspaceSubagentRoot(params.workspacePath),
    });
  }

  const agents: AgentSummary[] = [];
  const isolatedNames: string[] = [];
  for (const root of roots) {
    const paths = await collectAgentMarkdownPaths(root.rootPath);
    const state = params.runtimeState;
    const files = paths.map((agentPath) => ({
      agentPath,
      isolated: isolatedRoleName(basename(agentPath)),
    }));
    for (const { isolated } of files) if (isolated !== undefined) isolatedNames.push(isolated);
    const roles =
      state &&
      resolveTeamRoles(state, params.workspacePath, params.workspaceIdentity, isolatedNames);
    for (const { agentPath, isolated } of files) {
      // 设置页需要完整目录；会话发现须在读取内容前完成隔离校验。
      if (isolated !== undefined && state && (state.unavailable || !roles?.has(isolated))) continue;
      try {
        const markdown = await readFile(agentPath, "utf-8");
        const parsed = parseSubagentFile({
          content: markdown,
          path: agentPath,
          scope: root.scope,
        });
        if (parsed.diagnostic) {
          params.diagnostics.push(parsed.diagnostic);
          continue;
        }
        if (parsed.agent) {
          agents.push({
            ...parsed.agent,
            projectPath: root.scope === "workspace" ? params.workspacePath : undefined,
          });
        }
      } catch {
        params.diagnostics.push({
          code: "agent_read_failed",
          message: `Failed to read agent Markdown: ${agentPath}`,
          path: agentPath,
        });
      }
    }
  }

  return { agents, isolatedNames };
}

export async function collectAgentMarkdownPaths(rootPath: string): Promise<string[]> {
  const rootStat = await lstat(rootPath).catch(() => undefined);
  if (!rootStat?.isDirectory()) {
    return [];
  }

  const result: string[] = [];
  const entries = await readdir(rootPath, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = join(rootPath, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await collectAgentMarkdownPaths(entryPath)));
      continue;
    }
    if (entry.isFile() && /\.(md|markdown)$/iu.test(entry.name)) {
      result.push(entryPath);
    }
  }
  return result.sort((left, right) => left.localeCompare(right));
}
