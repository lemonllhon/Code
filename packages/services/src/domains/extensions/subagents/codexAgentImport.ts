import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  AgentDiagnostic,
  CodexAgentsDetectResult,
  CodexDetectedAgent,
  ImportCodexAgentsParams,
  ImportCodexAgentsResult,
  InstallRolePresetsParams,
  InstallRolePresetsResult,
  SubAgentConfig,
} from "@lcode/shared";
import {
  SPECIALIST_ROLE_PRESETS,
  SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS,
  findSpecialistRolePreset,
  isSpecialistReadOnlyRoleName,
  toSubAgentConfigFromRolePreset,
} from "@lcode/shared/specialist-role-presets";
import { parseCodexAgentToml, type ParsedCodexAgentToml } from "./codexTomlParser.js";
import { parseSubagentMarkdown, serializeSubagentMarkdown } from "./subagentMarkdown.js";
import {
  resolveUserHomeDir,
  resolveUserSubagentRoot,
  resolveWorkspaceSubagentRoot,
  type SubagentStorageOptions,
} from "./subagentStorage.js";

export { parseCodexAgentToml, type ParsedCodexAgentToml } from "./codexTomlParser.js";

export interface CodexImportOptions extends SubagentStorageOptions {
  codexHomeDir?: string;
}

export function resolveCodexAgentsDir(options?: CodexImportOptions): string {
  if (options?.codexHomeDir?.trim()) {
    return join(options.codexHomeDir.trim(), "agents");
  }
  const envCodexHome = !options?.homeDir ? process.env.CODEX_HOME?.trim() : undefined;
  const baseDir = envCodexHome || join(resolveUserHomeDir(options), ".codex");
  return join(baseDir, "agents");
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function detectCodexAgentsOnDisk(options?: CodexImportOptions): Promise<{
  result: CodexAgentsDetectResult;
  parsedAgents: ParsedCodexAgentToml[];
}> {
  const sourceDir = resolveCodexAgentsDir(options);
  const userAgentRoot = await resolveUserSubagentRoot(options);
  const diagnostics: AgentDiagnostic[] = [];
  const parsedAgents: ParsedCodexAgentToml[] = [];
  const agents: CodexDetectedAgent[] = [];

  let entries: string[];
  try {
    const dirEntries = await readdir(sourceDir, { withFileTypes: true });
    entries = dirEntries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".toml"))
      .map((entry) => join(sourceDir, entry.name))
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return {
        result: { sourceDir, found: false, agents: [], diagnostics: [] },
        parsedAgents: [],
      };
    }
    throw error;
  }

  for (const filePath of entries) {
    try {
      const content = await readFile(filePath, "utf-8");
      const parsed = parseCodexAgentToml(content, filePath);
      if (parsed.diagnostic) {
        diagnostics.push(parsed.diagnostic);
        continue;
      }
      if (!parsed.agent) continue;
      parsedAgents.push(parsed.agent);
      const targetPath = join(userAgentRoot, `${parsed.agent.name.toLowerCase()}.md`);
      agents.push({
        name: parsed.agent.name,
        description: parsed.agent.description,
        filePath,
        readOnly: isSpecialistReadOnlyRoleName(parsed.agent.name),
        alreadyExists: await fileExists(targetPath),
      });
    } catch (error) {
      diagnostics.push({
        code: "codex_agent_read_failed",
        message: error instanceof Error ? error.message : String(error),
        path: filePath,
      });
    }
  }

  return {
    result: {
      sourceDir,
      found: entries.length > 0,
      agents,
      diagnostics,
    },
    parsedAgents,
  };
}

export async function importCodexAgentsToDisk(
  params: ImportCodexAgentsParams,
  options?: CodexImportOptions,
): Promise<ImportCodexAgentsResult> {
  const { result, parsedAgents } = await detectCodexAgentsOnDisk(options);
  const targetDir = await resolveUserSubagentRoot(options);
  await mkdir(targetDir, { recursive: true });

  const requestedNames = params.names
    ? new Set(params.names.map((name) => name.trim().toLowerCase()))
    : null;
  const imported: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ name: string; error: string }> = [];

  for (const parsed of parsedAgents) {
    if (requestedNames && !requestedNames.has(parsed.name.toLowerCase())) continue;
    const preset = findSpecialistRolePreset(parsed.name);
    const config: SubAgentConfig = {
      name: parsed.name,
      description: parsed.description,
      systemPrompt: parsed.developerInstructions,
      color: preset?.color ?? "blue",
      injectAgentsMd: true,
      ...(preset?.readOnly
        ? { disallowedTools: [...SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS] }
        : {}),
    };
    const outcome = await writeValidatedSubagentConfig({
      config,
      targetDir,
      scope: "user",
      overwrite: params.overwrite === true,
    });
    if (outcome.status === "written") imported.push(parsed.name);
    else if (outcome.status === "skipped") skipped.push(parsed.name);
    else failed.push({ name: parsed.name, error: outcome.error });
  }

  return { sourceDir: result.sourceDir, imported, skipped, failed };
}

export async function installRolePresetsToDisk(
  params: InstallRolePresetsParams,
  options?: SubagentStorageOptions,
): Promise<InstallRolePresetsResult> {
  const scope = params.scope ?? "user";
  const targetDir =
    scope === "workspace"
      ? resolveWorkspaceSubagentRoot(requireWorkspacePath(params.workspacePath))
      : await resolveUserSubagentRoot(options);
  await mkdir(targetDir, { recursive: true });

  const requestedNames = params.presetNames
    ? new Set(params.presetNames.map((name) => name.trim().toLowerCase()))
    : null;
  const installed: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ name: string; error: string }> = [];

  for (const preset of SPECIALIST_ROLE_PRESETS) {
    if (requestedNames && !requestedNames.has(preset.name.toLowerCase())) continue;
    const outcome = await writeValidatedSubagentConfig({
      config: toSubAgentConfigFromRolePreset(preset),
      targetDir,
      scope,
      overwrite: params.overwrite === true,
    });
    if (outcome.status === "written") installed.push(preset.name);
    else if (outcome.status === "skipped") skipped.push(preset.name);
    else failed.push({ name: preset.name, error: outcome.error });
  }

  return { installed, skipped, failed };
}

async function writeValidatedSubagentConfig(params: {
  config: SubAgentConfig;
  targetDir: string;
  scope: "user" | "workspace";
  overwrite: boolean;
}): Promise<{ status: "written" } | { status: "skipped" } | { status: "failed"; error: string }> {
  const filePath = join(params.targetDir, `${params.config.name.trim().toLowerCase()}.md`);
  if (!params.overwrite && (await fileExists(filePath))) {
    return { status: "skipped" };
  }
  try {
    const markdown = serializeSubagentMarkdown(params.config);
    const verified = parseSubagentMarkdown({
      content: markdown,
      path: filePath,
      scope: params.scope,
    });
    if (verified.diagnostic || !verified.agent) {
      return {
        status: "failed",
        error: verified.diagnostic?.message ?? `Invalid markdown for ${basename(filePath)}`,
      };
    }
    await writeFile(filePath, markdown, "utf-8");
    return { status: "written" };
  } catch (error) {
    return {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function requireWorkspacePath(workspacePath: string | undefined): string {
  const value = workspacePath?.trim();
  if (!value) throw new Error("Workspace path is required for workspace role presets");
  return value;
}
