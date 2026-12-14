import { access, mkdir } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { atomicWriteText } from "#src/foundation/fs/atomicFileUtils.js";
import {
  createAgentStateId,
  type AgentSummary,
  type BuiltInSubagentModelSelectionOverrides,
  type ImportRolesParams,
  type ImportRolesResult,
  type SubAgentConfig,
} from "@lcode/shared";
import {
  SPECIALIST_ROLE_PRESETS,
  SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS,
  isCoreBuiltInSubagentName,
  isValidSubagentName,
} from "@lcode/shared/specialist-role-presets";
import { normalizeSubagentModelSelection } from "./subagentModelSelection.js";
import { parseSubagentMarkdown, serializeSubagentMarkdown } from "./subagentMarkdown.js";
import {
  resolveUserSubagentRoot,
  resolveWorkspaceSubagentRoot,
  type SubagentStorageOptions,
} from "./subagentStorage.js";

function isPathInsideRoot(rootDir: string, candidatePath: string): boolean {
  const rel = relative(resolve(rootDir), resolve(candidatePath));
  return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** 构造 10 个内置增强版研发专业角色摘要（默认动态继承会话模型与推理强度，允许按需覆写与启停）。 */
export function createBuiltInSpecialistAgentSummaries(
  modelSelectionOverrides: BuiltInSubagentModelSelectionOverrides = {},
): AgentSummary[] {
  return SPECIALIST_ROLE_PRESETS.map((preset) => {
    const override = modelSelectionOverrides[preset.name];
    return {
      id: createAgentStateId({ name: preset.name, scope: "built-in", source: "built-in" }),
      name: preset.name,
      description: preset.description,
      color: preset.color,
      injectAgentsMd: true,
      maxTurns: preset.maxTurns,
      modelSelection: override,
      modelSelectionOverride: override,
      systemPrompt: preset.systemPrompt,
      ...(preset.readOnly
        ? {
            disallowedTools: [...SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS],
            permissionMode: preset.permissionMode ?? "plan",
          }
        : preset.permissionMode
          ? { permissionMode: preset.permissionMode }
          : {}),
      path: `built-in:${preset.name}`,
      scope: "built-in",
      source: "built-in",
      enabled: true,
      readOnly: true,
    };
  });
}

/**
 * 批量导入 LCode 角色配置到目标作用域（用户目录或工作区 `.lcode/agents`）。
 * 逐条做名称合法性、核心内置保留名冲突、路径边界与 Markdown 往返校验，使用原子写落盘。
 */
export async function importRolesToDisk(
  params: ImportRolesParams,
  options?: SubagentStorageOptions,
): Promise<ImportRolesResult> {
  const scope = params.scope ?? "user";
  const targetDir =
    scope === "workspace"
      ? resolveWorkspaceSubagentRoot(requireWorkspacePath(params.workspacePath))
      : await resolveUserSubagentRoot(options);
  await mkdir(targetDir, { recursive: true });

  const imported: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ name: string; error: string }> = [];
  const seenInBatch = new Set<string>();

  for (const rawConfig of params.roles) {
    const name = rawConfig.name.trim();
    const key = name.toLowerCase();
    if (!isValidSubagentName(name)) {
      failed.push({
        name: name || "(unnamed)",
        error: "Name must be 2–50 letters, numbers, hyphens (-), or underscores (_)",
      });
      continue;
    }
    if (isCoreBuiltInSubagentName(name)) {
      failed.push({
        name,
        error: `Agent name "${name}" is reserved by a core built-in agent`,
      });
      continue;
    }
    if (seenInBatch.has(key)) {
      skipped.push(name);
      continue;
    }
    seenInBatch.add(key);

    const description = rawConfig.description.trim();
    const systemPrompt = rawConfig.systemPrompt.trim();
    if (!description || !systemPrompt) {
      failed.push({
        name,
        error: "Both description and systemPrompt are required",
      });
      continue;
    }

    const normalized: SubAgentConfig = {
      ...rawConfig,
      name,
      description,
      systemPrompt,
      modelSelection: normalizeSubagentModelSelection(rawConfig.modelSelection),
    };
    const outcome = await writeValidatedSubagentConfig({
      config: normalized,
      targetDir,
      scope,
      overwrite: params.overwrite === true,
    });
    if (outcome.status === "written") imported.push(name);
    else if (outcome.status === "skipped") skipped.push(name);
    else failed.push({ name, error: outcome.error });
  }

  return { imported, skipped, failed };
}

async function writeValidatedSubagentConfig(params: {
  config: SubAgentConfig;
  targetDir: string;
  scope: "user" | "workspace";
  overwrite: boolean;
}): Promise<{ status: "written" } | { status: "skipped" } | { status: "failed"; error: string }> {
  const filePath = join(params.targetDir, `${params.config.name.trim().toLowerCase()}.md`);
  if (!isPathInsideRoot(params.targetDir, filePath)) {
    return { status: "failed", error: `Invalid target path for agent "${params.config.name}"` };
  }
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
    await atomicWriteText(filePath, markdown);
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
  if (!value) throw new Error("Workspace path is required for workspace role import");
  return value;
}
