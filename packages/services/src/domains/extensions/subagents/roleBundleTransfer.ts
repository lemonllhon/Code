import { access, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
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
  roleFileName,
  SPECIALIST_ROLE_PRESETS,
  SPECIALIST_ROLE_READ_ONLY_DISALLOWED_TOOLS,
} from "@lcode/shared/specialist-role-presets";
import { parseSubagentMarkdown, serializeSubagentMarkdown } from "./subagentMarkdown.js";
import {
  collectExistingAgentNamesInDir,
  isPathInsideRoot,
  sanitizeAndValidateSubAgentConfig,
} from "./subagentFileSafety.js";
import {
  resolveUserSubagentRoot,
  resolveWorkspaceSubagentRoot,
  type SubagentStorageOptions,
} from "./subagentStorage.js";

const MAX_IMPORT_ROLES_COUNT = 100;
const MAX_IMPORT_PAYLOAD_BYTES = 2 * 1024 * 1024;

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
 * 逐条做字段强校验、核心内置保留名防护、路径边界与 Markdown 往返校验，使用原子写落盘。
 */
export async function importRolesToDisk(
  params: ImportRolesParams,
  options?: SubagentStorageOptions,
): Promise<ImportRolesResult> {
  if (!Array.isArray(params.roles)) throw new Error("roles must be an array");
  if (params.roles.length > MAX_IMPORT_ROLES_COUNT) {
    throw new Error(`Cannot import more than ${MAX_IMPORT_ROLES_COUNT} roles in a single request`);
  }
  if (Buffer.byteLength(JSON.stringify(params.roles), "utf8") > MAX_IMPORT_PAYLOAD_BYTES) {
    throw new Error("Role import payload exceeds maximum size limit (2 MiB)");
  }

  const scope = params.scope ?? "user";
  const targetDir =
    scope === "workspace"
      ? resolveWorkspaceSubagentRoot(requireWorkspacePath(params.workspacePath))
      : await resolveUserSubagentRoot(options);
  await mkdir(targetDir, { recursive: true });
  const existingNames = await collectExistingAgentNamesInDir(targetDir);

  const imported: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ name: string; error: string }> = [];
  const seenInBatch = new Set<string>();

  for (const rawConfig of params.roles) {
    const rawName =
      rawConfig &&
      typeof rawConfig === "object" &&
      typeof (rawConfig as { name?: unknown }).name === "string"
        ? (rawConfig as { name: string }).name.trim()
        : "";
    let normalized: SubAgentConfig;
    try {
      normalized = sanitizeAndValidateSubAgentConfig(rawConfig);
    } catch (error) {
      failed.push({
        name: rawName || "(unnamed)",
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    const key = normalized.name.toLowerCase();
    if (seenInBatch.has(key)) {
      skipped.push(normalized.name);
      continue;
    }
    seenInBatch.add(key);

    if (params.overwrite !== true && existingNames.has(key)) {
      skipped.push(normalized.name);
      continue;
    }

    const outcome = await writeValidatedSubagentConfig({
      config: normalized,
      targetDir,
      scope,
      overwrite: params.overwrite === true,
    });
    if (outcome.status === "written") {
      existingNames.add(key);
      imported.push(normalized.name);
    } else if (outcome.status === "skipped") {
      skipped.push(normalized.name);
    } else {
      failed.push({ name: normalized.name, error: outcome.error });
    }
  }

  return { imported, skipped, failed };
}

async function writeValidatedSubagentConfig(params: {
  config: SubAgentConfig;
  targetDir: string;
  scope: "user" | "workspace";
  overwrite: boolean;
}): Promise<{ status: "written" } | { status: "skipped" } | { status: "failed"; error: string }> {
  const ordinary = join(params.targetDir, roleFileName(params.config.name));
  const isolated = join(params.targetDir, roleFileName(params.config.name, true));
  // 覆盖导入保留已有文件的权限，避免旧角色包意外解除隔离。
  const filePath =
    (await fileExists(isolated)) || (params.config.isolated && !(await fileExists(ordinary)))
      ? isolated
      : ordinary;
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
