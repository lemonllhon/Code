import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  parsePairingDeepLink,
  type PairingDeepLinkRoute,
} from "./features/remote-pairing/pairingDeepLink.js";
import {
  MobilePairingPage,
  resolvePairingLocale,
  type PairingPhaseKind,
} from "./features/remote-pairing/MobilePairingPage.js";
import { PairingActionButton, PairingShell } from "./features/remote-pairing/PairingShell.js";
import { loadStoredPairingCredential } from "./features/remote-pairing/pairingCredentialStore.js";
import type { MobileDataServices } from "./features/remote-pairing/pairingSockets.js";

type WorkspaceShellModule = typeof import("./app/webWorkspaceShell.js");

declare global {
  interface Window {
    __lcodeWebBootMounted?: boolean;
    __lremoteBootError?: string;
  }
}

const SHELL_COPY = {
  "zh-CN": {
    loadingTitle: "授权完成，正在加载工作区界面…",
    loadingHint: "首次加载需要下载工作区脚本，请稍候。",
    failedTitle: "工作区界面加载失败",
    failedHint: "网络连接可能中断，请重试加载；如使用直连较慢，可在移动端配置代理加速。",
    retry: "重试加载",
  },
  "en-US": {
    loadingTitle: "Authorized. Loading workspace UI…",
    loadingHint: "Downloading workspace assets for the first load.",
    failedTitle: "Failed to load workspace UI",
    failedHint: "Network connection may have been interrupted. Retry loading the workspace.",
    retry: "Retry",
  },
} as const;

let workspaceShellPromise: Promise<WorkspaceShellModule> | null = null;

/**
 * 按需加载完整工作区壳；失败时清掉缓存 Promise，允许用户原地重试而不丢失已建立的连接。
 */
function loadWorkspaceShell(): Promise<WorkspaceShellModule> {
  if (!workspaceShellPromise) {
    workspaceShellPromise = import("./app/webWorkspaceShell.js").catch((error: unknown) => {
      workspaceShellPromise = null;
      throw error;
    });
  }
  return workspaceShellPromise;
}

const root = createRoot(document.getElementById("root")!);

// 手机配对深链入口(specs/mobile-remote-control-cf-workers.md「移动端」):
// /p/<roomId>#c=<capability> 轻量化首屏先走双方授权,进入等待桌面确认或建桥阶段后再并行预加载
// 完整工作区壳,避免移动端先下载 ~10 MB 工作区代码才开始配对握手导致二维码超时。
function MobilePairingGate({ route }: { route: PairingDeepLinkRoute }) {
  const [services, setServices] = useState<MobileDataServices | null>(null);
  const [shellModule, setShellModule] = useState<WorkspaceShellModule | null>(null);
  const [shellError, setShellError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const locale = resolvePairingLocale();
  const copy = SHELL_COPY[locale];

  const handlePhaseChange = useCallback((phase: PairingPhaseKind) => {
    // 仅在配对套接字已打开（等待桌面点击允许）或已进入数据建桥后后台预热工作区包，
    // 避免与首包 /ws/pair 握手争抢带宽。
    if (phase === "waiting-confirm" || phase === "bridging") {
      void loadWorkspaceShell().then(
        (mod) => setShellModule(mod),
        () => {
          // 预热失败静默忽略；真正接管后由显式加载分支呈现错误与重试。
        },
      );
    }
  }, []);

  const onConnected = useCallback((connected: MobileDataServices) => {
    // 从远端项目配对也需要窗口本地根；各远端项目随后通过目录绑定自己的 facade。
    setServices(connected.createWorkspaceServiceAccessor?.({ kind: "local" }) ?? connected);
  }, []);

  useEffect(() => {
    if (!services || shellModule) return;
    let cancelled = false;
    setShellError(null);
    void loadWorkspaceShell().then(
      (mod) => {
        if (!cancelled) setShellModule(mod);
      },
      (error: unknown) => {
        if (!cancelled) {
          setShellError(error instanceof Error ? error.message : String(error));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [services, shellModule, loadAttempt]);

  if (services && shellModule) {
    return shellModule.buildAppShellElement(services, {
      remoteBrowserNavigationScope:
        loadStoredPairingCredential()?.deviceId ?? route.roomId ?? undefined,
    });
  }

  if (services) {
    if (shellError) {
      return (
        <PairingShell phase="shell-error">
          <div className="lcode-pairing-header">
            <span className="lcode-pairing-dot lcode-pairing-dot--error" />
            <h1 className="lcode-pairing-title">{copy.failedTitle}</h1>
          </div>
          <p className="lcode-pairing-text lcode-pairing-text--break">{shellError}</p>
          <p className="lcode-pairing-text">{copy.failedHint}</p>
          <PairingActionButton onClick={() => setLoadAttempt((value) => value + 1)}>
            {copy.retry}
          </PairingActionButton>
        </PairingShell>
      );
    }
    return (
      <PairingShell phase="loading-shell">
        <div className="lcode-pairing-header">
          <span className="lcode-pairing-dot lcode-pairing-dot--active" />
          <h1 className="lcode-pairing-title">{copy.loadingTitle}</h1>
        </div>
        <p className="lcode-pairing-text">{copy.loadingHint}</p>
      </PairingShell>
    );
  }

  return (
    <MobilePairingPage route={route} onConnected={onConnected} onPhaseChange={handlePhaseChange} />
  );
}

function renderEntryError(error: unknown): void {
  const locale = resolvePairingLocale();
  const copy = SHELL_COPY[locale];
  const message = error instanceof Error ? error.message : String(error);
  window.__lremoteBootError = message;
  root.render(
    <PairingShell phase="boot-error">
      <div className="lcode-pairing-header">
        <span className="lcode-pairing-dot lcode-pairing-dot--error" />
        <h1 className="lcode-pairing-title">{copy.failedTitle}</h1>
      </div>
      <p className="lcode-pairing-text lcode-pairing-text--break">{message}</p>
      <PairingActionButton onClick={() => window.location.reload()}>
        {copy.retry}
      </PairingActionButton>
    </PairingShell>,
  );
}

async function bootstrapWebApp() {
  window.__lcodeWebBootMounted = true;

  // 配对深链必须在加载完整工作区包之前分流:配对阶段没有可用的 /api/server-info,
  // 也不能先阻塞下载 ~10 MB 桌面工作区代码再建立 /ws/pair 通道。
  const pairingRoute = parsePairingDeepLink(window.location.pathname, window.location.hash);
  if (pairingRoute) {
    root.render(<MobilePairingGate route={pairingRoute} />);
    return;
  }

  try {
    const shell = await loadWorkspaceShell();
    await shell.renderStandardWebApp(root);
  } catch (error) {
    renderEntryError(error);
  }
}

void bootstrapWebApp();
