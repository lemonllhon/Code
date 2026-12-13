// Adapted from the supplied lemon-codex-x 0.1.0 (MIT) for Lemon Codex.
// Verified against local OpenAI.Codex build 26.1201.5006.0 (Release 26.1201.41126)
// and live probes against https://codex-cloud-backend.chatgpt.com/grpc on 2026-12-09.

export const PROVIDER_ID = "lemon-codex";
export const PROVIDER_NAME = "Lemon Codex";
export const DISPLAY_PREFIX = "Lemon Codex · ";

export const ASB_BASE_URL = "https://codex-cloud-backend.chatgpt.com";
export const ASB_GRPC_URL = `${ASB_BASE_URL}/grpc`;

// Verified in OpenAI.Codex 26.1201.5006.0 (codex-api/src/endpoint/images.rs) and live probes on 2026-12-09
// (HTTP 200 -> model: "gpt-image-2-codex", independent 24h quota pool x-codex-active-limit: "imagegen_premium").
export const CHATGPT_CODEX_IMAGES_GEN_URL =
  "https://chatgpt.com/backend-api/codex/images/generations";
export const CHATGPT_CODEX_IMAGES_EDIT_URL = "https://chatgpt.com/backend-api/codex/images/edits";

export const CODEX_ORIGINATOR = "LCode";
export const CODEX_PRODUCT_SKU = "codex";
export const CODEX_USER_AGENT = "LCode Lemon-Codex/1.0.0";

export const RPC_METHODS = Object.freeze({
  LIST_MODELS: "/oaiproto.codex_app_server_backend.DiscoveryService/ListModels",
  READ_RATE_LIMITS: "/oaiproto.codex_app_server_backend.DiscoveryService/ReadAccountRateLimits",
  PREWARM: "/oaiproto.codex_app_server_backend.ThreadService/Prewarm",
  RESUME: "/oaiproto.codex_app_server_backend.ThreadService/Resume",
  ATTACH: "/oaiproto.codex_app_server_backend.ThreadService/Attach",
  ADD_USER_MESSAGE: "/oaiproto.codex_app_server_backend.ThreadService/AddUserMessage",
  RESPOND_SERVER_REQUEST: "/oaiproto.codex_app_server_backend.ThreadService/RespondServerRequest",
  INTERRUPT_TURN: "/oaiproto.codex_app_server_backend.ThreadService/InterruptTurn",
  READ_THREAD: "/oaiproto.codex_app_server_backend.ThreadService/ReadThread",
  READ_ADMISSION_POLICY:
    "/oaiproto.codex_app_server_backend.ThreadService/ReadThreadAdmissionPolicy",
  LIST_THREADS: "/oaiproto.codex_app_server_backend.ThreadService/ListThreads",
  ARCHIVE_THREAD: "/oaiproto.codex_app_server_backend.ThreadService/ArchiveThread",
});

export const VALID_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// Verified from OpenAI.Codex 26.1201.5006.0 (app-server-host.js & ASB protobuf schemas)
// and live probes on codex-cloud-backend.chatgpt.com/grpc on 2026-12-09.
export const VALID_SERVICE_TIERS = ["fast", "flex", "ultrafast"];

// Verified live against codex-cloud-backend.chatgpt.com/grpc on 2026-12-09:
// Empty aeon_child turns consume ~11,200 cloud prompt tokens (cloud system prompt + built-in tools).
export const AEON_CLOUD_BASELINE_TOKENS = 12000;
// Verified live on codex-cloud-backend.chatgpt.com/grpc (684,635 inputTokens TURN_STATUS_COMPLETED on gpt-6.2-astra)
// and in Codex Desktop webview.asar (workPreferences.tokenGroup: Math.min(modelContextWindow, max_context_window)).
export const MAX_MODEL_CONTEXT_WINDOW = 872000;
// Conservative head+tail cap for a single tool output (~20K tokens) to prevent one giant output
// from exhausting the thread context window on its own.
export const MAX_TOOL_OUTPUT_CHARS = 80000;
// 单次 unary AddUserMessage（冷重放完整历史）的 UTF-8 JSON 安全字节预算，为上游 4 MiB gRPC 单帧上限预留指令与 Schema 余量。
export const MAX_UNARY_HISTORY_UTF8_BYTES = 2800000;

// Built-in Codex Cloud aeon_child tool and namespace names verified live on 2026-12-09.
// Client tools sharing these names are shadowed by the cloud sandbox (which fails with
// "No execution environment" under deferredEnvironment=true) unless aliased before Prewarm.
export const LOCAL_TOOL_ALIAS_PREFIX = "local__";
export const CLOUD_BUILTIN_TOOL_NAMES = new Set([
  "exec_command",
  "write_stdin",
  "apply_patch",
  "view_image",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  "wait_for_environment",
  "clock__curr_time",
  "image_gen__imagegen",
  "message_user__request_user_input",
  "exec",
  "wait",
  "request_user_input_async",
  "send_message_to_user_async",
  "spawn_agent",
  "send_message",
  "wait_agent",
  "list_agents",
  "interrupt_agent",
  "followup_task",
  "shell",
  "shell_command",
  "local_shell",
  "update_plan",
  "request_user_input",
  "send_input",
  "close_agent",
  "resume_agent",
]);
export const CLOUD_BUILTIN_NAMESPACES = new Set(["functions", "collaboration"]);

// Verified live from DiscoveryService/ListModels + ~/.codex/models_cache.json on 2026-12-09 (exact 8 models).
// context = default context_window (Codex Cloud applies effective_context_window_percent=95%);
// maxContext = max_context_window ceiling (872,000 -> 828,400 effective when overridden via Prewarm config).
export const DEFAULT_MODELS = Object.freeze([
  {
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2-Sol",
    name: `${DISPLAY_PREFIX}GPT-6.2-Sol`,
    context: 500000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "medium",
    serviceTiers: ["fast"],
    family: "6.2",
    latest: true,
    image: true,
  },
  {
    id: "gpt-6.2-astra",
    displayName: "GPT-6.2-Astra",
    name: `${DISPLAY_PREFIX}GPT-6.2-Astra`,
    context: 272000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    serviceTiers: ["fast"],
    family: "6.2",
    latest: true,
    image: true,
  },
  {
    id: "gpt-6.1-terra",
    displayName: "GPT-6.1 Terra",
    name: `${DISPLAY_PREFIX}GPT-6.1 Terra`,
    context: 500000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "medium",
    serviceTiers: ["fast"],
    family: "6.1",
    latest: true,
    image: true,
  },
  {
    id: "gpt-6.1-sol",
    displayName: "GPT-6.1-Sol",
    name: `${DISPLAY_PREFIX}GPT-6.1-Sol`,
    context: 500000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "medium",
    serviceTiers: ["fast"],
    family: "6.1",
    latest: false,
    image: true,
  },
  {
    id: "gpt-6-sol",
    displayName: "GPT-6-Sol",
    name: `${DISPLAY_PREFIX}GPT-6-Sol`,
    context: 272000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "medium",
    serviceTiers: ["fast"],
    family: "6.0",
    latest: false,
    image: true,
  },
  {
    id: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    name: `${DISPLAY_PREFIX}GPT-6-Luna`,
    context: 272000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "low",
    serviceTiers: ["fast"],
    family: "6.0",
    latest: true,
    image: true,
  },
  {
    id: "gpt-6-astra",
    displayName: "GPT-6-Astra",
    name: `${DISPLAY_PREFIX}GPT-6-Astra`,
    context: 272000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "high",
    serviceTiers: ["fast"],
    family: "6.0",
    latest: false,
    image: true,
  },
  {
    id: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    name: `${DISPLAY_PREFIX}GPT-5.6-Luna`,
    context: 272000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    defaultEffort: "low",
    serviceTiers: ["fast"],
    family: "5.6",
    latest: true,
    image: true,
  },
]);

export const DEFAULT_IMAGE_MODEL_ID = "gpt-image-2";

// Image model aliases routed through direct /backend-api/codex/images/* (server returns model: "gpt-image-2-codex")

export const IMAGE_MODEL_ALIASES = Object.freeze([
  "gpt-image-2",
  "gpt-image-2-codex",
  "gpt-image-2.6",
  "gpt-image-2.5",
  "gpt-image-1.5",
  "gpt-image-1",
  "gpt-image-1-mini",
]);

// Virtual image generation model backed by Codex native /backend-api/codex/images/* (primary)

export const DEFAULT_IMAGE_MODELS = Object.freeze([
  {
    id: DEFAULT_IMAGE_MODEL_ID,
    displayName: "GPT Image 2",
    name: `${DISPLAY_PREFIX}GPT Image 2`,
    description: "Native Codex image generation & editing.",
    context: 272000,
    maxContext: 872000,
    output: 128000,
    efforts: ["low", "medium", "high"],
    defaultEffort: "low",
    serviceTiers: [],
    family: "image",
    latest: true,
    image: true,
    imageOutput: true,
  },
]);

export function isImageGenerationModel(modelId) {
  const cleanId = stripProviderPrefix(modelId).toLowerCase();
  return (
    DEFAULT_IMAGE_MODELS.some((m) => m.id.toLowerCase() === cleanId) ||
    IMAGE_MODEL_ALIASES.includes(cleanId)
  );
}

export function normalizeEffort(raw, fallback = "medium") {
  if (!raw || typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (VALID_EFFORTS.includes(v)) return v;
  if (v === "minimal" || v === "none" || v === "min") return "low";
  if (v === "standard") return "medium";
  if (v === "extended") return "high";
  if (v === "extra_high" || v === "extra-high" || v === "extrahigh" || v === "very_high")
    return "xhigh";
  // DotCloud rejects "persistent" with HTTP 400 ("'disabled' is not supported for 'reasoning.effort'"),
  // and "ultra" runs single-turn inference at multi_agent_reasoning_effort="xhigh" instead of "max";
  // map them safely to "max" (verified deepest single-turn reasoning depth across all 8 models).
  if (v === "maximum" || v === "persistent" || v === "ultra") return "max";
  return fallback;
}

export function mapThinkingBudgetToEffort(budgetTokens) {
  const n = Number(budgetTokens || 0);
  if (!Number.isFinite(n) || n <= 0) return "high";
  if (n <= 4096) return "low";
  if (n <= 12000) return "medium";
  if (n <= 24000) return "high";
  if (n <= 48000) return "xhigh";
  return "max";
}

export function clampEffortForModel(modelId, effort) {
  const norm = normalizeEffort(effort, "medium");
  return norm;
}

export function normalizeServiceTier(raw, fallback = null) {
  if (raw === undefined) return fallback;
  if (raw === null) return null;
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (v === "default" || v === "standard" || v === "auto" || v === "none" || v === "off")
    return null;
  if (v === "priority" || v === "fast") return "fast";
  if (v === "flex" || v === "ultrafast") return v;
  return fallback;
}

export function stripProviderPrefix(modelId) {
  if (!modelId || typeof modelId !== "string") return "gpt-6.2-sol";
  let m = modelId.trim();
  if (m.toLowerCase().startsWith(`${PROVIDER_ID}/`)) {
    m = m.slice(PROVIDER_ID.length + 1);
  }
  if (m.startsWith(DISPLAY_PREFIX)) {
    const label = m.slice(DISPLAY_PREFIX.length).trim();
    const hit = [...DEFAULT_MODELS, ...DEFAULT_IMAGE_MODELS].find(
      (x) => x.displayName.toLowerCase() === label.toLowerCase(),
    );
    if (hit) return hit.id;
  }
  return m || "gpt-6.2-sol";
}

export function getModelContextWindow(modelId) {
  const cleanId = stripProviderPrefix(modelId).toLowerCase();
  const hit = DEFAULT_MODELS.find((m) => m.id.toLowerCase() === cleanId);
  return Number(hit?.context || 272000);
}

export function getMaxModelContextWindow(modelId) {
  const cleanId = stripProviderPrefix(modelId).toLowerCase();
  const hit = DEFAULT_MODELS.find((m) => m.id.toLowerCase() === cleanId);
  return Number(hit?.maxContext || MAX_MODEL_CONTEXT_WINDOW);
}

export function normalizeModelContextWindow(raw, fallback = null) {
  if (raw === undefined) return fallback;
  if (raw === null || raw === false || raw === 0) return null;
  if (raw === true) return MAX_MODEL_CONTEXT_WINDOW;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (!v) return fallback;
    if (
      v === "default" ||
      v === "standard" ||
      v === "off" ||
      v === "false" ||
      v === "0" ||
      v === "none"
    )
      return null;
    if (v === "max" || v === "872k" || v === "extended" || v === "true")
      return MAX_MODEL_CONTEXT_WINDOW;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 32000) {
      return Math.min(Math.floor(n), MAX_MODEL_CONTEXT_WINDOW);
    }
    return fallback;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw <= 0) return null;
    if (raw >= 32000) return Math.min(Math.floor(raw), MAX_MODEL_CONTEXT_WINDOW);
  }
  return fallback;
}
