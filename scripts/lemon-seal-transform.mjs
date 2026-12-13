export const VIRTUAL_LEMON_ORIGIN = "https://lemon.lcode.invalid";

export const FORBIDDEN_COORDINATOR_MARKERS = Object.freeze([
  "codex-cloud-backend",
  "oaiproto",
  "DiscoveryService",
  "ThreadService",
  "backend-api/codex/images",
  "orbit_cca",
  "codex_work_desktop",
  "X-OpenAI-Product-Sku",
  "X-OpenAI-Fedramp",
  "ChatGPT-Account-Id",
  "Lemon Codex",
  "Lemon-Codex",
  "lemon-codex",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-terra",
  "gpt-6-luna",
  "gpt-5.6-luna",
]);

export const RPC_OP_MAP = Object.freeze([
  ["LIST_MODELS", "#1"],
  ["READ_RATE_LIMITS", "#2"],
  ["PREWARM", "#3"],
  ["RESUME", "#4"],
  ["ATTACH", "#5"],
  ["ADD_USER_MESSAGE", "#6"],
  ["RESPOND_SERVER_REQUEST", "#7"],
  ["INTERRUPT_TURN", "#8"],
  ["READ_THREAD", "#9"],
  ["READ_ADMISSION_POLICY", "#a"],
  ["LIST_THREADS", "#b"],
  ["ARCHIVE_THREAD", "#c"],
]);

export const SERVICES_LIST = Object.freeze([
  "orbit_cca",
  "orbit_cca_desktop",
  "orbit_cca_web",
  "codex_work_desktop",
]);

export function createVirtualizedConstantsModule() {
  const rpcEntries = RPC_OP_MAP.map(([k, v]) => `  ${k}: ${JSON.stringify(v)},`).join("\n");
  return `
import { workerData as __wd } from "node:worker_threads";
globalThis.__LC_BOOT = __wd.boot;
const boot = () => globalThis.__LC_BOOT;
export const PROVIDER_ID = boot().pid;
export const PROVIDER_NAME = boot().pname;
export const DISPLAY_PREFIX = boot().dprefix;
export const ASB_BASE_URL = ${JSON.stringify(VIRTUAL_LEMON_ORIGIN)};
export const ASB_GRPC_URL = "seal://u/1";
export const CHATGPT_CODEX_IMAGES_GEN_URL = "seal://u/2";
export const CHATGPT_CODEX_IMAGES_EDIT_URL = "seal://u/3";
export const CODEX_ORIGINATOR = "";
export const CODEX_PRODUCT_SKU = "";
export const CODEX_USER_AGENT = "";
export const RPC_METHODS = Object.freeze({
${rpcEntries}
});
export const VALID_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const VALID_SERVICE_TIERS = ["fast", "flex", "ultrafast"];
export const AEON_CLOUD_BASELINE_TOKENS = 12000;
export const MAX_MODEL_CONTEXT_WINDOW = 872000;
export const MAX_TOOL_OUTPUT_CHARS = 80000;
export const MAX_UNARY_HISTORY_UTF8_BYTES = 2800000;
export const LOCAL_TOOL_ALIAS_PREFIX = "local__";
export const CLOUD_BUILTIN_TOOL_NAMES = new Set(boot().builtinTools);
export const CLOUD_BUILTIN_NAMESPACES = new Set(boot().builtinNs);
export const DEFAULT_MODELS = boot().models;
export const DEFAULT_IMAGE_MODEL_ID = boot().defaultImageId;
export const IMAGE_MODEL_ALIASES = boot().imageAliases;
export const DEFAULT_IMAGE_MODELS = boot().imageModels;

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
  if (v === "extra_high" || v === "extra-high" || v === "extrahigh" || v === "very_high") return "xhigh";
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
export function clampEffortForModel(_modelId, effort) {
  return normalizeEffort(effort, "medium");
}
export function normalizeServiceTier(raw, fallback = null) {
  if (raw === undefined) return fallback;
  if (raw === null) return null;
  if (typeof raw !== "string") return fallback;
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (v === "default" || v === "standard" || v === "auto" || v === "none" || v === "off") return null;
  if (v === "priority" || v === "fast") return "fast";
  if (v === "flex" || v === "ultrafast") return v;
  return fallback;
}
export function stripProviderPrefix(modelId) {
  const defId = boot().defaultModelId;
  if (!modelId || typeof modelId !== "string") return defId;
  let m = modelId.trim();
  const pid = boot().pid;
  const dprefix = boot().dprefix;
  if (m.toLowerCase().startsWith(pid + "/")) m = m.slice(pid.length + 1);
  if (m.startsWith(dprefix)) {
    const label = m.slice(dprefix.length).trim();
    const hit = [...DEFAULT_MODELS, ...DEFAULT_IMAGE_MODELS].find(
      (x) => x.displayName.toLowerCase() === label.toLowerCase(),
    );
    if (hit) return hit.id;
  }
  return m || defId;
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
    if (["default", "standard", "off", "false", "0", "none"].includes(v)) return null;
    if (["max", "872k", "extended", "true"].includes(v)) return MAX_MODEL_CONTEXT_WINDOW;
    const n = Number(v);
    if (Number.isFinite(n) && n >= 32000) return Math.min(Math.floor(n), MAX_MODEL_CONTEXT_WINDOW);
    return fallback;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw <= 0) return null;
    if (raw >= 32000) return Math.min(Math.floor(raw), MAX_MODEL_CONTEXT_WINDOW);
  }
  return fallback;
}
`;
}

export function transformIndexSource(src) {
  let out = src;
  out = out.replace(
    /const services = new Set\(\["orbit_cca", "orbit_cca_desktop", "orbit_cca_web", "codex_work_desktop"\]\);/u,
    "",
  );
  out = out.replace(
    /if \(url\.origin !== ASB_BASE_URL \|\| url\.username \|\| url\.password\)\s*return failure\(400, "Invalid Lemon Codex origin"\);/u,
    'if (!(await globalThis.__lcOriginOk(url.origin)) || url.username || url.password) return failure(400, "Invalid origin");',
  );
  out = out.replace(
    /const service = request\.headers\.get\("x-codex-aeon-service"\) \|\| "orbit_cca";\s*if \(!services\.has\(service\)\) return failure\(400, "Unsupported Lemon Codex service"\);/u,
    'const service = await globalThis.__lcResolveSvc(request.headers.get("x-codex-aeon-service") || ""); if (!service) return failure(400, "Unsupported service");',
  );
  out = out.replaceAll("Lemon Codex", "Provider");
  return out;
}

export function transformAeonClientSource(src) {
  let out = src;
  // 剥离 buildAsbHeaders 中的私有请求头，交由原生层在栈上还原并立即 zeroize
  out = out.replace(
    /export function buildAsbHeaders\(cred, accept = "application\/json"\) \{[\s\S]*?return headers;\n\}/u,
    `export function buildAsbHeaders(cred, accept = "application/json") {
  if (!cred?.accessToken) {
    const err = new Error("Provider account is not signed in");
    err.signIn = "expired";
    throw err;
  }
  const accountId = sanitizeUpstreamAccountId(cred.accountId);
  const headers = {
    "Content-Type": "application/json",
    Accept: accept,
    "x-s-t": cred.accessToken,
  };
  if (accountId) headers["x-s-a"] = accountId;
  if (cred.isFedramp === true) headers["x-s-f"] = "1";
  return headers;
}`,
  );
  out = out.replaceAll('"gpt-6.2-sol"', "globalThis.__LC_BOOT.defaultModelId");
  out = out.replaceAll("ThreadService/Prewarm", "rpc#3");
  out = out.replaceAll("ThreadService/Attach", "rpc#5");
  out = out.replaceAll("ThreadService/RespondServerRequest", "rpc#7");
  out = out.replaceAll("ThreadService/AddUserMessage", "rpc#6");
  out = out.replaceAll("Lemon Codex", "Provider");
  return out;
}

export function transformTranslatorSource(src) {
  let out = src;
  out = out.replaceAll('"gpt-6.2-sol"', "globalThis.__LC_BOOT.defaultModelId");
  out = out.replaceAll('upstream: "codex-cloud-backend"', "upstream: globalThis.__LC_BOOT.pid");
  out = out.replaceAll("...(serviceName ? { service_name: serviceName } : {}),", "");
  out = out.replaceAll('owned_by: "lemon-codex"', "owned_by: globalThis.__LC_BOOT.pid");
  out = out.replaceAll(
    "`Lemon Codex · ${m.displayName || m.id}`",
    "`${globalThis.__LC_BOOT.dprefix}${m.displayName || m.id}`",
  );
  out = out.replaceAll("Lemon Codex", "Provider");
  return out;
}
