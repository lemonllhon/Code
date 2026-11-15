import {
  readMcpToolApprovals,
  readMcpServerPolicy,
  readMcpCredentialReferences,
  mcpCredentialReferenceFields,
  type McpServerPolicy,
  type McpToolApprovals,
  type McpServerConfig,
  type LCodeMcpServer,
} from "@lcode/shared";
import {
  readMcpVersionProbeTimeout,
  parseMcpVersionProbeTimeout,
} from "./mcpVersionProbeTimeout.js";
export { hasValidMcpVersionProbeTimeout } from "./mcpVersionProbeTimeout.js";

const MCP_SECTIONS = ["zcodeagentmcp"] as const;

export type ServerScope = (typeof MCP_SECTIONS)[number];
type ConfigStorageLevel = "user" | "workspace";
export type McpEditorMode = "form" | "json";

export interface McpValueRow {
  id: number;
  value: string;
}

export interface McpEnvRow extends McpValueRow {
  name: string;
}

export interface FormState extends McpServerPolicy {
  name: string;
  scope: ServerScope;
  storageLevel: ConfigStorageLevel;
  type: "stdio" | "http" | "sse";
  command: string;
  args: McpValueRow[];
  env: McpEnvRow[];
  cwd?: string;
  isolation?: "session" | "workspace";
  url: string;
  headers: string;
  bearerTokenEnvVar: string;
  envHttpHeadersJson: string;
  timeoutMs: string;
  startupTimeoutMs: string;
  versionProbeTimeoutMs: string;
  enabledTools: string;
  disabledTools: string;
  toolApprovals: McpToolApprovals;
  oauth?: string;
  protocolVersion: string;
}

export const EMPTY_FORM: FormState = {
  name: "",
  scope: "zcodeagentmcp",
  storageLevel: "user",
  type: "stdio",
  command: "",
  args: [],
  env: [],
  url: "",
  headers: "",
  bearerTokenEnvVar: "",
  envHttpHeadersJson: "",
  timeoutMs: "",
  startupTimeoutMs: "",
  versionProbeTimeoutMs: "",
  enabledTools: "",
  disabledTools: "",
  toolApprovals: {},
  oauth: "",
  protocolVersion: "",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serverToForm(server: LCodeMcpServer): FormState {
  const cfg = server.config;
  let type: FormState["type"];
  if (cfg.type === "sse") {
    type = "sse";
  } else if (cfg.command) {
    type = "stdio";
  } else {
    type = "http";
  }
  return {
    name: server.name,
    scope: "zcodeagentmcp",
    storageLevel: server.scope === "workspace" ? "workspace" : "user",
    type,
    command: cfg.command ?? "",
    ...stdioFields(cfg),
    isolation: readIsolation(cfg.isolation),
    url: cfg.url ?? "",
    headers: cfg.headers ? JSON.stringify(cfg.headers, null, 2) : "",
    ...readMcpServerPolicy(cfg, server.scope === "user"),
    ...credentialReferencesToForm(cfg, server.scope === "user"),
    timeoutMs: typeof cfg.timeoutMs === "number" ? String(cfg.timeoutMs) : "",
    startupTimeoutMs: typeof cfg.startupTimeoutMs === "number" ? String(cfg.startupTimeoutMs) : "",
    versionProbeTimeoutMs: readMcpVersionProbeTimeout(cfg.versionProbeTimeoutMs),
    enabledTools: formatToolNames(cfg.enabledTools),
    disabledTools: formatToolNames(cfg.disabledTools),
    toolApprovals: readMcpToolApprovals(cfg.toolApprovals, server.scope === "user"),
    oauth: isRecord(cfg.oauth) ? JSON.stringify(cfg.oauth, null, 2) : "",
    // 非法枚举值归一为未设置（等价 auto），与 shared DTO 的 isMcpProtocolVersion
    // 静默丢弃行为对齐；否则 config 里的手滑值会让协议版本下拉显示空白。
    protocolVersion: isMcpProtocolVersion(cfg.protocolVersion) ? cfg.protocolVersion : "",
  };
}

export function formToConfig(
  form: FormState,
  allowToolGrants = form.storageLevel === "user",
): McpServerConfig {
  const timeoutMs = parseTimeoutMs(form.timeoutMs);
  const startupTimeoutMs = parseTimeoutMs(form.startupTimeoutMs);
  const versionProbeTimeoutMs = parseMcpVersionProbeTimeout(form.versionProbeTimeoutMs);
  const enabledTools = parseToolNames(form.enabledTools);
  const disabledTools = parseToolNames(form.disabledTools);
  const toolApprovals = readMcpToolApprovals(form.toolApprovals, allowToolGrants);
  const policy = {
    ...readMcpServerPolicy(form, allowToolGrants),
    ...(Object.keys(toolApprovals).length ? { toolApprovals } : {}),
    ...(startupTimeoutMs !== undefined ? { startupTimeoutMs } : {}),
    ...(versionProbeTimeoutMs !== undefined ? { versionProbeTimeoutMs } : {}),
    ...(enabledTools !== undefined ? { enabledTools } : {}),
    ...(disabledTools !== undefined ? { disabledTools } : {}),
  };
  if (form.type === "stdio") {
    return {
      ...policy,
      type: "stdio",
      command: form.command,
      // 参数中的空格和显式空串都属于该参数，不能通过拼接或 split 重建。
      args: form.args.map(({ value }) => value),
      ...(form.env.length
        ? { env: Object.fromEntries(form.env.map(({ name, value }) => [name, value])) }
        : {}),
      ...(form.cwd !== undefined ? { cwd: form.cwd } : {}),
      ...(form.isolation !== undefined ? { isolation: form.isolation } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(form.protocolVersion
        ? { protocolVersion: form.protocolVersion as McpServerConfig["protocolVersion"] }
        : {}),
    };
  }

  let headers: Record<string, string> | undefined;
  if (form.headers.trim()) {
    try {
      headers = JSON.parse(form.headers) as Record<string, string>;
    } catch {
      // ignore invalid json until save validation
    }
  }

  let oauth: McpServerConfig["oauth"] | undefined;
  if (form.oauth?.trim()) {
    try {
      oauth = JSON.parse(form.oauth) as McpServerConfig["oauth"];
    } catch {
      // ignore invalid json until save validation
    }
  }

  return {
    ...policy,
    type: form.type,
    ...(form.isolation !== undefined ? { isolation: form.isolation } : {}),
    url: form.url,
    headers,
    ...readMcpCredentialReferences(credentialReferenceDraft(form) ?? {}, allowToolGrants),
    ...(oauth !== undefined ? { oauth } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(form.protocolVersion
      ? { protocolVersion: form.protocolVersion as McpServerConfig["protocolVersion"] }
      : {}),
  };
}

function stdioFields(config: McpServerConfig): Pick<FormState, "args" | "env" | "cwd"> {
  return {
    args: (config.args ?? []).map((value, id) => ({ id, value })),
    env: Object.entries(config.env ?? {}).map(([name, value], id) => ({ id, name, value })),
    cwd: typeof config.cwd === "string" ? config.cwd : undefined,
  };
}

function readIsolation(value: unknown): FormState["isolation"] {
  return value === "session" || value === "workspace" ? value : undefined;
}

export function hasValidMcpStdioFields(form: FormState): boolean {
  if (form.type !== "stdio") return true;
  const names = new Set<string>();
  for (const { name, value } of form.env) {
    if (
      !name.trim() ||
      name.includes("=") ||
      name.includes("\0") ||
      value.includes("\0") ||
      names.has(name)
    )
      return false;
    names.add(name);
  }
  return form.args.every(({ value }) => !value.includes("\0"));
}

function formatToolNames(value: unknown): string {
  return Array.isArray(value) ? (value.length === 0 ? "[]" : value.join(", ")) : "";
}

function parseToolNames(value: string): string[] | undefined {
  if (value.trim() === "[]") return [];
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length ? [...new Set(names)] : undefined;
}

function parseTimeoutMs(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export function formToJsonDraft(form: FormState): string {
  const fallbackName = form.name.trim() || "my-mcp-server";
  return JSON.stringify({ [fallbackName]: formToConfig(form, true) }, null, 2);
}

export function jsonDraftToForm(jsonText: string, fallback: FormState): FormState {
  const parsed = JSON.parse(jsonText) as unknown;

  let serverName = fallback.name.trim();
  let serverConfig: unknown = parsed;

  if (isRecord(parsed) && isRecord(parsed.mcpServers)) {
    const entries = Object.entries(parsed.mcpServers).filter(([, value]) => isRecord(value));
    if (entries.length !== 1) {
      throw new Error("JSON 模式暂时只支持一次编辑一个 MCP server");
    }
    const [singleName, singleConfig] = entries[0]!;
    serverName = singleName;
    serverConfig = singleConfig;
  } else if (isRecord(parsed)) {
    const entries = Object.entries(parsed).filter(([, value]) => isRecord(value));
    if (
      entries.length === 1 &&
      !("type" in parsed) &&
      !("command" in parsed) &&
      !("url" in parsed)
    ) {
      const [singleName, singleConfig] = entries[0]!;
      serverName = singleName;
      serverConfig = singleConfig;
    }
  }

  if (!isRecord(serverConfig)) {
    throw new Error("JSON 内容不是有效的 MCP server 配置对象");
  }

  if (!serverName) {
    throw new Error("JSON 模式需要提供 server 名称");
  }

  const normalizedConfig = serverConfig as McpServerConfig;
  let normalizedType: FormState["type"];
  if (normalizedConfig.type === "sse") {
    normalizedType = "sse";
  } else if (normalizedConfig.command) {
    normalizedType = "stdio";
  } else {
    normalizedType = "http";
  }
  if (
    normalizedType === "stdio" &&
    ((normalizedConfig.args !== undefined &&
      (!Array.isArray(normalizedConfig.args) ||
        normalizedConfig.args.some((arg) => typeof arg !== "string"))) ||
      (normalizedConfig.env !== undefined &&
        (!isRecord(normalizedConfig.env) ||
          Object.values(normalizedConfig.env).some((value) => typeof value !== "string"))))
  ) {
    throw new Error("MCP args / env");
  }
  if (normalizedType !== "stdio" && fallback.storageLevel === "user") {
    if (
      !mcpCredentialReferenceFields.bearerTokenEnvVar.safeParse(normalizedConfig.bearerTokenEnvVar)
        .success ||
      !mcpCredentialReferenceFields.envHttpHeaders.safeParse(normalizedConfig.envHttpHeaders)
        .success
    ) {
      throw new Error("Invalid MCP environment credential references");
    }
  }

  return {
    name: serverName,
    scope: fallback.scope,
    storageLevel: fallback.storageLevel,
    type: normalizedType,
    command: normalizedConfig.command ?? "",
    ...stdioFields(normalizedConfig),
    isolation: readIsolation(normalizedConfig.isolation),
    url: normalizedConfig.url ?? "",
    headers: normalizedConfig.headers ? JSON.stringify(normalizedConfig.headers, null, 2) : "",
    ...readMcpServerPolicy(normalizedConfig, true),
    ...credentialReferencesToForm(normalizedConfig, fallback.storageLevel === "user"),
    // JSON 模式会先转成 FormState 再保存；这里必须保留 timeoutMs，
    // 否则用户粘贴的 MCP tool 超时配置会被表单保存链路吞掉。
    timeoutMs:
      typeof normalizedConfig.timeoutMs === "number" ? String(normalizedConfig.timeoutMs) : "",
    // JSON 模式没有 OAuth 表单控件，但保存仍会走 FormState；
    // 需要隐藏保留 oauth，避免 Notion 等授权型 MCP 被保存成裸连配置。
    startupTimeoutMs:
      typeof normalizedConfig.startupTimeoutMs === "number"
        ? String(normalizedConfig.startupTimeoutMs)
        : "",
    enabledTools: formatToolNames(normalizedConfig.enabledTools),
    versionProbeTimeoutMs: readMcpVersionProbeTimeout(normalizedConfig.versionProbeTimeoutMs),
    disabledTools: formatToolNames(normalizedConfig.disabledTools),
    toolApprovals: readMcpToolApprovals(normalizedConfig.toolApprovals, true),
    oauth: isRecord(normalizedConfig.oauth) ? JSON.stringify(normalizedConfig.oauth, null, 2) : "",
    // 手工配置的 protocolVersion 兼容开关也必须保留，否则 UI 编辑保存后
    // 会被表单链路吞掉，非标 legacy server 的兼容配置被静默还原成 auto。
    // 非法枚举值同样归一为未设置，不把可立即发现的配置错误留给连接阶段。
    protocolVersion: isMcpProtocolVersion(normalizedConfig.protocolVersion)
      ? normalizedConfig.protocolVersion
      : "",
  };
}

function credentialReferencesToForm(config: McpServerConfig, allowReferences: boolean) {
  return {
    bearerTokenEnvVar:
      allowReferences && typeof config.bearerTokenEnvVar === "string"
        ? config.bearerTokenEnvVar
        : "",
    envHttpHeadersJson:
      allowReferences && config.envHttpHeaders ? JSON.stringify(config.envHttpHeaders) : "",
  };
}

function credentialReferenceDraft(form: FormState): Record<string, unknown> | undefined {
  try {
    return {
      bearerTokenEnvVar: form.bearerTokenEnvVar.trim() || undefined,
      envHttpHeaders: form.envHttpHeadersJson.trim()
        ? JSON.parse(form.envHttpHeadersJson)
        : undefined,
    };
  } catch {
    return undefined;
  }
}

export function hasValidMcpCredentialReferences(form: FormState): boolean {
  if (form.type === "stdio" || form.storageLevel !== "user") return true;
  const draft = credentialReferenceDraft(form);
  return (
    !!draft &&
    mcpCredentialReferenceFields.bearerTokenEnvVar.safeParse(draft.bearerTokenEnvVar).success &&
    mcpCredentialReferenceFields.envHttpHeaders.safeParse(draft.envHttpHeaders).success
  );
}

// 与 shared 层 convertToLCodeAgentMcpServer 的 isMcpProtocolVersion 守卫保持同一语义：
// 非法枚举值在 UI 读取侧就归一为未设置（等价 auto），不留给连接阶段。
function isMcpProtocolVersion(value: unknown): value is "legacy" | "auto" | "2026-07-28" {
  return value === "legacy" || value === "auto" || value === "2026-07-28";
}
