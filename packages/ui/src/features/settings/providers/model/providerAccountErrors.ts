/** 只识别 Host 的固定依赖错误码；RPC/厂商错误正文可能含私有数据，禁止原样展示。 */
export function getProviderAccountDependencyError(
  cause: unknown,
):
  | "awsQuickDesktopRequired"
  | "awsQuickKeyringRequired"
  | "claudeCliRequired"
  | "grokCliRequired"
  | "localSigninMissing"
  | "localSigninUnreadable"
  | "zcodeKeystoreProtected"
  | "agyCliRequired"
  | "agyDownloadFailed"
  | "agyChecksumFailed"
  | "agyInstallFailed"
  | "agyPlatformUnsupported"
  | "agyBridgeRequired"
  | "agyKeyringRequired"
  | null {
  const value =
    typeof cause === "string"
      ? cause
      : cause && typeof cause === "object" && "message" in cause
        ? cause.message
        : undefined;
  if (value === "OAUTH_AWS_QUICK_DESKTOP_REQUIRED" || value === "awsQuickDesktopRequired")
    return "awsQuickDesktopRequired";
  if (value === "OAUTH_AWS_QUICK_KEYRING_REQUIRED" || value === "awsQuickKeyringRequired")
    return "awsQuickKeyringRequired";
  if (value === "OAUTH_CLAUDE_CLI_REQUIRED" || value === "claudeCliRequired")
    return "claudeCliRequired";
  if (value === "OAUTH_GROK_CLI_REQUIRED" || value === "grokCliRequired") return "grokCliRequired";
  if (value === "OAUTH_LOCAL_SIGNIN_MISSING" || value === "localSigninMissing")
    return "localSigninMissing";
  if (value === "OAUTH_LOCAL_SIGNIN_UNREADABLE" || value === "localSigninUnreadable")
    return "localSigninUnreadable";
  if (value === "OAUTH_ZCODE_KEYSTORE_PROTECTED" || value === "zcodeKeystoreProtected")
    return "zcodeKeystoreProtected";
  if (value === "OAUTH_AGY_CLI_REQUIRED" || value === "agyCliRequired") return "agyCliRequired";
  // 下载与安装属于 Host 依赖准备，不能将其显示成 Google 拒绝授权。
  if (value === "OAUTH_AGY_DOWNLOAD_FAILED" || value === "agyDownloadFailed")
    return "agyDownloadFailed";
  if (value === "OAUTH_AGY_CHECKSUM_FAILED" || value === "agyChecksumFailed")
    return "agyChecksumFailed";
  if (value === "OAUTH_AGY_INSTALL_FAILED" || value === "agyInstallFailed")
    return "agyInstallFailed";
  if (value === "OAUTH_AGY_PLATFORM_UNSUPPORTED" || value === "agyPlatformUnsupported")
    return "agyPlatformUnsupported";
  if (value === "OAUTH_AGY_BRIDGE_REQUIRED" || value === "agyBridgeRequired")
    return "agyBridgeRequired";
  if (value === "OAUTH_AGY_KEYRING_REQUIRED" || value === "agyKeyringRequired")
    return "agyKeyringRequired";
  return null;
}
