const CURSOR_AUXILIARY = new Set([
  "/aiserver.v1.ServerConfigService/GetServerConfig",
  "/aiserver.v1.DashboardService/GetFilteredUsageEvents",
  "/aiserver.v1.DashboardService/GetMe",
  "/aiserver.v1.DashboardService/GetPlanInfo",
  "/aiserver.v1.DashboardService/GetHardLimit",
  "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
  "/aiserver.v1.AiService/AvailableModels",
  "/agent.v1.AgentService/GetUsableModels",
]);
/** 仅放行已核对的辅助接口；不能按整个域名或路径前缀豁免推理 POST。 */
export function isPluginAuxiliaryRequest(
  channel: string,
  input: string | URL | Request,
  init: RequestInit = {},
): boolean {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (channel === "bigmodel" || channel === "zai") {
    const origins =
      channel === "bigmodel"
        ? ["https://bigmodel.cn", "https://open.bigmodel.cn"]
        : ["https://api.z.ai", "https://z.ai"];
    return (
      origins.includes(url.origin) &&
      !url.username &&
      !url.password &&
      (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() === "POST" &&
      /^\/api\/biz\/v1\/organization\/[^/]+\/projects\/[^/]+\/api_keys\/[^/]+\/access_tokens$/.test(
        url.pathname,
      )
    );
  }
  if (channel === "aws-quick") {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !url.hostname.endsWith(".plato.ai.aws.dev")
    )
      return false;
    if (
      url.pathname === "/integration/quick-work/upload-attachment" ||
      url.pathname === "/integration/quick-work/attachment-dlp-status"
    )
      return true;
    if (
      url.pathname !== "/integration/quick-work/qbs-event" ||
      typeof init.body !== "string" ||
      init.body.length > 16384
    )
      return false;
    try {
      const body = JSON.parse(init.body);
      // invokeAgent 是通用 RPC；仅允许社区图片协议的文件上传路径，不豁免任意云端执行。
      return (
        body.eventType === "getAvailableEntitlementUnits" ||
        (body.eventType === "invokeAgent" &&
          /^files\/upload\/[a-f0-9-]{36}$/.test(body.eventBody?.invokeAgent?.path ?? "") &&
          body.eventBody.invokeAgent.queryParams?._method === "POST" &&
          typeof body.eventBody.invokeAgent.body?.attachmentId === "string")
      );
    } catch {
      return false;
    }
  }
  if (channel === "kiro") {
    const headers = new Headers(
      init.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    // API Key 首次发现也发生在推理 operation；仅控制面 root/target 豁免，运行时 POST 仍限一次。
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      ["management.us-east-1.kiro.dev", "management.eu-central-1.kiro.dev"].includes(
        url.hostname,
      ) &&
      url.pathname === "/" &&
      (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase() === "POST" &&
      headers.get("tokentype") === "API_KEY" &&
      [
        "AmazonCodeWhispererService.GetProfile",
        "KiroControlPlaneBearerService.ListAvailableModels",
        "AmazonCodeWhispererService.GetUsageLimits",
      ].includes(headers.get("x-amz-target") ?? "")
    );
  }
  return (
    (channel === "cursor" &&
      url.hostname === "api2.cursor.sh" &&
      CURSOR_AUXILIARY.has(url.pathname)) ||
    (channel === "zed" && url.hostname === "cloud.zed.dev" && url.pathname === "/client/llm_tokens")
  );
}
