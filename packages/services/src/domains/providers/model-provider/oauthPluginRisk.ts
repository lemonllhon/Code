/** 第三方 OAuth 插件自定义风险说明的最大 Unicode 码点长度（magpie #9171）。 */
export const OAUTH_PLUGIN_RISK_NOTE_MAX = 300;

/** 拒绝除常规空白（\t/\r/\n）外的控制字符（Cc）和格式/Bidi 覆写字符（Cf），防止欺骗性文本伪造安全声明。 */
const DISALLOWED_RISK_CHARS_RE = /[\p{Cc}\p{Cf}]/u;

export interface OAuthPluginRisk {
  readonly risk: boolean;
  readonly riskNote?: string;
}

/**
 * 解析并安全清洗本地 OAuth 插件的风险声明：
 * - `true`：声明存在封禁风险，使用 LCode 内置警示文案；
 * - 非空字符串：合并为单行纯文本，若包含 Unicode 控制字符或 Bidi/格式字符（如 U+202E）则丢弃自定义文本并保留 `risk: true`（降级内置文案）；超过 300 码点以 `…` 截断；
 * - 其他值（`false`、空串、数字、对象等）：视为未声明；插件只能追加风险提示，不能消除内置提示。
 */
export function parseOAuthPluginRisk(raw: unknown): OAuthPluginRisk {
  if (raw === true) return { risk: true };
  if (typeof raw !== "string") return { risk: false };
  const normalized = raw.trim().replace(/\s+/gu, " ");
  if (!normalized) return { risk: false };
  const withoutCommonWhitespace = raw.replace(/[\t\r\n]/gu, " ");
  if (DISALLOWED_RISK_CHARS_RE.test(withoutCommonWhitespace)) {
    return { risk: true };
  }
  const codePoints = Array.from(normalized);
  const riskNote =
    codePoints.length > OAUTH_PLUGIN_RISK_NOTE_MAX
      ? `${codePoints
          .slice(0, OAUTH_PLUGIN_RISK_NOTE_MAX - 1)
          .join("")
          .trimEnd()}…`
      : normalized;
  return { risk: true, riskNote };
}

/**
 * 兼容从插件目录的 package.json 读取 `lcode.providers.<id>.risk` 或 `magpie.providers.<id>.risk`。
 * JSON 损坏或结构不符时静默返回 `{ risk: false }`，不阻断合法插件安装。
 */
export function readPackageJsonProviderRisk(rawJson: string, providerId: string): OAuthPluginRisk {
  if (!providerId.trim()) return { risk: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.replace(/^\uFEFF/u, ""));
  } catch {
    return { risk: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { risk: false };
  const pkg = parsed as Record<string, unknown>;
  for (const namespace of ["lcode", "magpie"] as const) {
    const block = pkg[namespace];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    const providers = (block as Record<string, unknown>).providers;
    if (!providers || typeof providers !== "object" || Array.isArray(providers)) continue;
    const provider = (providers as Record<string, unknown>)[providerId];
    if (!provider || typeof provider !== "object" || Array.isArray(provider)) continue;
    if (Object.hasOwn(provider, "risk")) {
      return parseOAuthPluginRisk((provider as Record<string, unknown>).risk);
    }
  }
  return { risk: false };
}
