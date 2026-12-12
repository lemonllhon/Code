import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const child = spawn(
  process.execPath,
  [
    "--import",
    "tsx",
    "--test",
    // 多个夹具并发冷启动 Vite 会让第一张页面在应用初始化前就导航超时。
    "--test-concurrency=1",
    "packages/ui/src/features/app-shell/side-pane/SidePaneToolNavigation.test.tsx",
    "packages/ui/src/features/conversation/model/selectionSideChatCreation.test.ts",
    "packages/ui/src/features/conversation/timeline/selectionSideChatRecovery.test.ts",
    "packages/ui/src/features/app-shell/model/sidePaneToolWindow.test.ts",
    "packages/ui/src/features/git/model/sidePaneGitOwnership.test.ts",
    "packages/ui/src/features/git/store/commitReviewPane.test.ts",
    "packages/ui/src/features/git/store/commitReviewNavigationStore.test.ts",
    "packages/ui/src/features/browser-use/hooks/useDetachedBrowserScreenshotRequest.test.ts",
    "packages/desktop/scripts/tool-windows.e2e.test.mjs",
    "packages/desktop/scripts/tool-window-browser.e2e.test.mjs",
    "packages/desktop/scripts/browser-guest-admission.e2e.test.mjs",
    "packages/desktop/src/main/browser-view/browserWorkspaceScope.test.ts",
    "packages/desktop/src/main/browser-view/browserScreenshotSurfaceIdentity.test.ts",
    "packages/web/test/side-pane-recovery.test.mjs",
    "packages/web/test/side-chat-navigation.test.mjs",
  ],
  {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, TSX_TSCONFIG_PATH: "packages/ui/tsconfig.json" },
  },
);
child.once("error", (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
