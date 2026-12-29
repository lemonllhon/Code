import { applyTheme } from "@lcode/ui/useTheme";
import { THEME_STORAGE_KEY } from "@lcode/ui/theme-config";
import type { Root as ReactRoot } from "react-dom/client";
import {
  AppErrorBoundary,
  Button,
  Root,
  LCodeIntlProvider,
  generateMobileDeviceFingerprint,
  setStreamClientId,
  type Theme,
} from "@lcode/ui";
import "@lcode/ui/styles.css";
import { connectViaWebSocket } from "@lcode/client";
import type { ServerRemoteInfo } from "@lcode/shared";
import { WebCallbackPage } from "../features/auth/WebCallbackPage.js";
import { createWebAuthService } from "../features/auth/webAuthService.js";
import {
  WEB_ZAI_OAUTH_CONFIG,
  resolveWebAuthDevReturnTo,
} from "../features/auth/webZaiOAuthConfig.js";
import { parseOAuthState, resolveSafeAppReturnTo } from "../features/auth/oauthStateCodec.js";
import {
  ConversationShareLandingLoader,
  ConversationShareLandingStatus,
} from "../features/share/ConversationShareLandingPage.js";
import {
  ConversationSharePreviewClient,
  resolveConversationShareRouteLocale,
} from "../features/share/conversationSharePreviewClient.js";
import {
  isConversationSharePath,
  resolveConversationShareCodeFromPath,
} from "../features/share/conversationShareRoute.js";
import { WEB_DEFAULT_THEME, resolveWebInitialTheme } from "./webThemeSeed.js";
import { createWebPlatform } from "./createWebPlatform.js";

// connectViaWebSocket 的返回即 app shell 需要的 services 面;不直接命名 IServiceAccessor,
// 避免 packages/web 为类型引入对 @lcode/services 的直接依赖。
export type WebServices = Awaited<ReturnType<typeof connectViaWebSocket>>;

export interface WebBootstrapResult {
  wsUrl: string;
  initialWorkspaceAbsPath?: string;
  initialWorkspaceIdentity?: string;
  initialTaskId?: string;
  restoreSession?: boolean;
  allowOpenWorkspace?: boolean;
  remoteBrowserNavigationScope?: string;
}

let shellRuntimeInitialized = false;

function resolveWebThemePreference(defaultTheme: Theme = WEB_DEFAULT_THEME): Theme {
  let saved: string | null;
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    // 隐私模式或受限存储读取失败时回退默认主题。
    saved = null;
  }
  return resolveWebInitialTheme({ storedTheme: saved, defaultTheme });
}

function ensureShellRuntimeInitialized(): void {
  if (shellRuntimeInitialized) return;
  shellRuntimeInitialized = true;
  applyTheme(
    resolveWebThemePreference(
      isConversationSharePath(window.location.pathname) ? "zai-light" : undefined,
    ),
  );
  // 初始化 Web 端流式 clientId，确保所有 hook 在首次渲染前就使用稳定 ID。
  setStreamClientId(generateMobileDeviceFingerprint());
}

function isWebOAuthCallback(params: URLSearchParams): boolean {
  return (
    ["/cn/share/callback", "/share/callback"].includes(window.location.pathname) &&
    params.has("state") &&
    (params.has("code") || params.has("error"))
  );
}

function resolveDefaultWsOrigin(): string {
  return `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
}

async function resolveWebBootstrap(): Promise<WebBootstrapResult> {
  const params = new URLSearchParams(window.location.search);
  const remoteId = params.get("remote");
  const wsUrl = remoteId
    ? `${resolveDefaultWsOrigin()}/ws/remote/${remoteId}`
    : `${resolveDefaultWsOrigin()}/ws`;

  if (remoteId) {
    return { wsUrl };
  }

  try {
    const response = await fetch("/api/server-info", {
      cache: "no-store",
    });
    if (!response.ok) {
      return { wsUrl };
    }
    const serverInfo = (await response.json()) as Partial<ServerRemoteInfo>;
    const workspace = Array.isArray(serverInfo.workspaces) ? serverInfo.workspaces[0] : undefined;
    return {
      wsUrl,
      ...(workspace?.path ? { initialWorkspaceAbsPath: workspace.path } : {}),
      ...(workspace?.workspaceIdentity
        ? { initialWorkspaceIdentity: workspace.workspaceIdentity }
        : {}),
    };
  } catch {
    return { wsUrl };
  }
}

function WebBootstrapErrorScreen({ message }: { message: string }) {
  return (
    <div className="h-dvh min-h-dvh w-screen bg-background text-foreground">
      <div className="mx-auto flex h-full w-full max-w-lg items-center px-4">
        <section className="w-full rounded-xl border border-card-border bg-card p-5">
          <div className="flex items-center gap-3">
            <span className="size-2 rounded-full bg-destructive" />
            <h1 className="text-ui-xs font-medium">
              {/^zh\b/i.test(navigator.language) ? "Web 启动失败" : "Web bootstrap failed"}
            </h1>
          </div>
          <p className="mt-2 break-all text-ui-xs/relaxed text-foreground-subtle">{message}</p>
          {/* 该屏渲染于任何 Provider 之外（renderWebBootstrapError），只可用无 Provider 依赖的
              根入口 Button；重试动作维持整页 reload。 */}
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="mt-4 px-3 py-2 text-ui-xs"
            onClick={() => {
              window.location.reload();
            }}
          >
            {/^zh\b/i.test(navigator.language) ? "重试" : "Retry"}
          </Button>
        </section>
      </div>
    </div>
  );
}

function renderWebBootstrapError(root: ReactRoot, error: unknown): void {
  document.title = "LCode - Web";
  root.render(
    <WebBootstrapErrorScreen message={error instanceof Error ? error.message : String(error)} />,
  );
}

/** 既有 bootstrap 与手机配对深链共用的 app shell: 配对完成后按完全相同的形态渲染镜像 UI。 */
export function buildAppShellElement(
  services: WebServices,
  bootstrap: Pick<
    WebBootstrapResult,
    | "initialWorkspaceAbsPath"
    | "initialWorkspaceIdentity"
    | "initialTaskId"
    | "restoreSession"
    | "allowOpenWorkspace"
    | "remoteBrowserNavigationScope"
  >,
) {
  ensureShellRuntimeInitialized();
  const platform = createWebPlatform();
  return (
    <AppErrorBoundary>
      <LCodeIntlProvider
        settingService={services.settingService}
        broadcastService={services.broadcastService}
      >
        <Root
          services={services}
          platform={platform}
          initialWorkspaceAbsPath={bootstrap.initialWorkspaceAbsPath}
          initialWorkspaceIdentity={bootstrap.initialWorkspaceIdentity}
          initialTaskId={bootstrap.initialTaskId}
          restoreSession={bootstrap.restoreSession}
          remoteBrowserNavigationScope={bootstrap.remoteBrowserNavigationScope}
          allowOpenWorkspace={bootstrap.allowOpenWorkspace}
          preferDirectoryBrowser
          supportsEmbeddedBrowser={false}
          allowRemoteWorkspace={false}
        />
      </LCodeIntlProvider>
    </AppErrorBoundary>
  );
}

/** 非 `/p` 路径（本地 Web Server、OAuth 回调、会话分享）的完整启动入口。 */
export async function renderStandardWebApp(root: ReactRoot): Promise<void> {
  ensureShellRuntimeInitialized();
  const webAuthService = createWebAuthService();
  const params = new URLSearchParams(window.location.search);

  if (isWebOAuthCallback(params)) {
    document.title = "LCode - Sign In";
    const callbackState = parseOAuthState(params.get("state") ?? "");
    const safeRetryTarget = resolveSafeAppReturnTo(callbackState?.app_return_to);
    root.render(
      <WebCallbackPage
        authService={webAuthService}
        onSuccess={({ appReturnTo }) => {
          window.location.replace(appReturnTo ?? "/");
        }}
        onRetry={() => {
          window.location.replace(safeRetryTarget ?? "/");
        }}
      />,
    );
    return;
  }

  if (isConversationSharePath(window.location.pathname)) {
    const routeLocale = resolveConversationShareRouteLocale(window.location.pathname);
    document.documentElement.lang = routeLocale;
    document.title = routeLocale === "zh-CN" ? "LCode 会话分享" : "LCode Conversation Share";
    const shareCode = resolveConversationShareCodeFromPath(window.location.pathname);
    if (!shareCode) {
      root.render(
        <ConversationShareLandingStatus
          state={{ kind: "error", error: "invalid_contract" }}
          locale={routeLocale}
        />,
      );
      return;
    }

    const endpointOrigin =
      import.meta.env.VITE_LCODE_BASE_URL?.trim().replace(/\/+$/u, "") || window.location.origin;
    const mockMode =
      import.meta.env.DEV && import.meta.env.VITE_CONVERSATION_SHARE_PREVIEW_MOCK === "true";
    console.info("[conversation-share-web]", "preview_runtime_initialized", {
      browserOrigin: window.location.origin,
      routeKind: "canonical",
      endpointOrigin,
      transport: mockMode ? "mock" : "fetch",
    });
    const client = mockMode
      ? new (
          await import("../features/share/mockConversationSharePreviewClient.js")
        ).MockConversationSharePreviewClient()
      : new ConversationSharePreviewClient({ baseUrl: `${endpointOrigin}/api/v1` });
    const getMockToken = () =>
      mockMode && window.sessionStorage.getItem("lcode:share:mock-auth") === "owner"
        ? "mock-owner-token"
        : null;
    const onLogout = () => {
      if (mockMode) {
        window.sessionStorage.removeItem("lcode:share:mock-auth");
        window.location.reload();
        return;
      }
      void webAuthService.logout();
    };
    root.render(
      <ConversationShareLandingLoader
        shareCode={shareCode}
        client={client}
        getAccessToken={() => getMockToken() ?? webAuthService.getLCodeJwtToken()}
        onLogin={(provider) => {
          if (mockMode) {
            window.sessionStorage.setItem("lcode:share:mock-auth", "owner");
            window.location.reload();
            return;
          }
          webAuthService.startLogin({
            provider,
            appReturnTo: window.location.href,
            redirectUri: WEB_ZAI_OAUTH_CONFIG.shareRedirectUri,
            devReturnTo: resolveWebAuthDevReturnTo(WEB_ZAI_OAUTH_CONFIG),
          });
        }}
        onLogout={onLogout}
        locale={routeLocale}
        theme={resolveWebThemePreference("zai-light")}
      />,
    );
    return;
  }

  let bootstrap: WebBootstrapResult;
  try {
    bootstrap = await resolveWebBootstrap();
  } catch (error) {
    renderWebBootstrapError(root, error);
    return;
  }

  try {
    const services = await connectViaWebSocket(bootstrap.wsUrl, {
      voiceInput: new URL(bootstrap.wsUrl).pathname === "/ws",
      onClose: () => {},
    });
    document.title = "LCode - Web + Server";

    root.render(buildAppShellElement(services, bootstrap));
  } catch (error) {
    renderWebBootstrapError(root, error);
  }
}
