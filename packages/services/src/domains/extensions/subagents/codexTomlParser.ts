import { parse as parseToml } from "smol-toml";
import type { AgentDiagnostic } from "@lcode/shared";
import {
  isCoreBuiltInSubagentName,
  isValidSubagentName,
} from "@lcode/shared/specialist-role-presets";

export interface ParsedCodexAgentToml {
  name: string;
  description: string;
  developerInstructions: string;
  filePath: string;
}

/**
 * 解析 Codex `agents/*.toml` 顶层角色字段（name / description / developer_instructions）。
 * 复用仓库已有 `smol-toml` 做完整标准 TOML 语法解析，不触碰 config.toml 或任何凭据配置。
 */
export function parseCodexAgentToml(
  content: string,
  filePath: string,
): { agent?: ParsedCodexAgentToml; diagnostic?: AgentDiagnostic } {
  const normalized = content.replace(/^\uFEFF/u, "");
  let parsed: Record<string, unknown>;
  try {
    const raw = parseToml(normalized);
    parsed = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (error) {
    return {
      diagnostic: {
        code: "codex_agent_invalid_toml",
        message: `Invalid Codex agent TOML (${filePath}): ${error instanceof Error ? error.message : String(error)}`,
        path: filePath,
      },
    };
  }

  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  const description = typeof parsed.description === "string" ? parsed.description.trim() : "";
  const developerInstructions =
    typeof parsed.developer_instructions === "string" ? parsed.developer_instructions.trim() : "";

  if (!name) {
    return {
      diagnostic: {
        code: "codex_agent_missing_name",
        message: `Codex agent TOML is missing "name": ${filePath}`,
        path: filePath,
      },
    };
  }
  if (!isValidSubagentName(name)) {
    return {
      diagnostic: {
        code: "codex_agent_invalid_name",
        message: `Codex agent name "${name}" contains unsupported characters: ${filePath}`,
        path: filePath,
      },
    };
  }
  if (isCoreBuiltInSubagentName(name)) {
    return {
      diagnostic: {
        code: "codex_agent_reserved_name",
        message: `Codex agent name "${name}" conflicts with built-in agent: ${filePath}`,
        path: filePath,
      },
    };
  }
  if (!description || !developerInstructions) {
    return {
      diagnostic: {
        code: "codex_agent_incomplete",
        message: `Codex agent "${name}" must provide both description and developer_instructions`,
        path: filePath,
      },
    };
  }
  return {
    agent: {
      name,
      description,
      developerInstructions,
      filePath,
    },
  };
}
