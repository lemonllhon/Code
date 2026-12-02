export type AuthorizationDependencyCode =
  | "OAUTH_AWS_QUICK_DESKTOP_REQUIRED"
  | "OAUTH_AWS_QUICK_KEYRING_REQUIRED"
  | "OAUTH_CLAUDE_CLI_REQUIRED"
  | "OAUTH_GROK_CLI_REQUIRED"
  | "OAUTH_LOCAL_SIGNIN_MISSING"
  | "OAUTH_LOCAL_SIGNIN_UNREADABLE"
  | "OAUTH_ZCODE_KEYSTORE_PROTECTED"
  | "OAUTH_AGY_CLI_REQUIRED"
  | "OAUTH_AGY_DOWNLOAD_FAILED"
  | "OAUTH_AGY_CHECKSUM_FAILED"
  | "OAUTH_AGY_INSTALL_FAILED"
  | "OAUTH_AGY_PLATFORM_UNSUPPORTED"
  | "OAUTH_AGY_KEYRING_REQUIRED"
  | "OAUTH_AGY_BRIDGE_REQUIRED";

/** 仅接受固定本地依赖事实；厂商拒绝正文提到 install/CLI 不能被误判成缺依赖。 */
export function readAuthorizationDependency(
  error: unknown,
): AuthorizationDependencyCode | undefined {
  let current = error;
  for (let depth = 0; current && depth < 8; depth++) {
    const value: {
      name?: unknown;
      status?: unknown;
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    } =
      typeof current === "object"
        ? (current as {
            name?: unknown;
            status?: unknown;
            code?: unknown;
            message?: unknown;
            cause?: unknown;
          })
        : { message: current };
    if (
      value.name === "AbortError" ||
      (typeof value.status === "number" && value.status >= 400 && value.status <= 599)
    )
      return undefined;
    for (const code of [
      "OAUTH_AWS_QUICK_DESKTOP_REQUIRED",
      "OAUTH_AWS_QUICK_KEYRING_REQUIRED",
      "OAUTH_CLAUDE_CLI_REQUIRED",
      "OAUTH_GROK_CLI_REQUIRED",
      "OAUTH_LOCAL_SIGNIN_MISSING",
      "OAUTH_LOCAL_SIGNIN_UNREADABLE",
      "OAUTH_ZCODE_KEYSTORE_PROTECTED",
      "OAUTH_AGY_CLI_REQUIRED",
      "OAUTH_AGY_DOWNLOAD_FAILED",
      "OAUTH_AGY_CHECKSUM_FAILED",
      "OAUTH_AGY_INSTALL_FAILED",
      "OAUTH_AGY_PLATFORM_UNSUPPORTED",
      "OAUTH_AGY_KEYRING_REQUIRED",
      "OAUTH_AGY_BRIDGE_REQUIRED",
    ] as const)
      if (value.code === code || value.message === code) return code;
    const message = typeof value.message === "string" ? value.message : "";
    if (/^Claude Code CLI is required(?:;|$)/u.test(message)) return "OAUTH_CLAUDE_CLI_REQUIRED";
    if (message.startsWith("install Grok Build first:")) return "OAUTH_GROK_CLI_REQUIRED";
    current = value.cause;
  }
  return undefined;
}
