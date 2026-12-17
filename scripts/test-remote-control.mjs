// tag 构建与本地使用同一组远控回归；UI 源码测试通过当前 tsconfig 解析别名。
import { spawn } from "node:child_process";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const files = [
  "scripts/project-native-admission.test.ts",
  "scripts/conversation-reconnect.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/transport-project-native.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/workflow-run-owner-protocol.integration.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol/v4-hydration-large-history.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/cold-event-boundaries.test.ts",
  "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/conversation-topic-contract.test.ts",
  "scripts/remote-control-persistence.test.mjs",
  "packages/server/src/remoteHost.test.ts",
  "packages/server/src/remote-relay/remoteRelay.test.ts",
  "packages/server/src/remote-relay/remoteRelayHotUpdate.test.ts",
  "packages/server/src/remote-relay/remoteRelaySupervisor.test.ts",
  "packages/rpc/test/channelServer.test.ts",
  "packages/rpc/test/proxyCancellation.test.ts",
  "packages/shared/src/domains/runtime-environment/remoteControlBridgeFrame.test.ts",
  "packages/shared/src/domains/runtime-environment/sshProxyBoundary.test.ts",
  "packages/desktop/src/main/remote/desktopRemoteControlController.test.ts",
  "packages/desktop/src/main/remote/desktopRemoteControlGatewayUpdate.test.ts",
  "packages/desktop/src/main/remote/desktopRemoteControlRestart.test.ts",
  "packages/desktop/src/main/remote/desktopRemoteControlTunnel.test.ts",
  "packages/desktop/src/main/remote/desktopRemoteControlFramePump.test.ts",
  "packages/desktop/src/host/workspace-runtime/windowWorkspaceAttachmentService.test.ts",
  "packages/desktop/src/host/workspace-runtime/windowWorkspaceReconnectOwner.test.ts",
  "packages/desktop/src/host/workspace-runtime/windowRemoteConnectionRegistry.test.ts",
  "packages/desktop/src/host/workspace-runtime/windowHostControllerService.test.ts",
  "packages/desktop/src/host/workspace-runtime/hostLifecycle.test.ts",
  "packages/desktop/src/host/workspace-runtime/remoteWorkspaceServiceCollection.projectNative.test.ts",
  "packages/desktop/src/host/workspace-runtime/remoteWorkspaceServiceCollection.runtimeEnvironment.test.ts",
  "packages/desktop/src/host/workspace-runtime/remoteWorkspaceServiceCollection.memorySettings.test.ts",
  "packages/services/src/domains/session/agent-host/projectNativeBridge.test.ts",
  "packages/services/src/foundation/lifecycle/serviceResourceLifecycle.test.ts",
  "packages/services/src/nodeResourceDisposal.test.ts",
  "packages/services/src/domains/providers/model-provider/providerServiceShutdown.test.ts",
  "packages/services/src/domains/workspace-git/git/gitReviewWorkspaceState.test.ts",
  "packages/services/src/domains/desktop-integration/cua-permission-broker/cuaPipSessionService.test.ts",
  "packages/ui/src/features/tool-calls/model/toolDiffPreview.test.ts",
  "packages/ui/src/features/conversation/timeline/conversationProjectionStore.workflowSync.test.ts",
  "packages/ui/src/features/tool-calls/core/fileSummaries.test.ts",
  "packages/ui/src/features/sidebar/hooks/groupedWorkspaceService.test.ts",
  "packages/ui/src/features/browser-use/hooks/remoteBrowserWorkspaceCatalog.test.ts",
  "packages/ui/src/features/remote-connection/hooks/windowWorkspaceReconnect.test.ts",
  "packages/ui/src/features/sidebar/hooks/useProjectWorkspacePreparation.test.ts",
  "packages/ui/src/features/remote-connection/model/remoteWorkspaceRemoval.test.ts",
  "packages/ui/src/features/sidebar/WorkspaceSidebarFooter.test.tsx",
  "packages/ui/src/features/settings/remote-control/MobileRemoteControlPanel.test.tsx",
  "packages/ui/src/features/settings/remote-control/RemoteControlSettingsSection.test.tsx",
  "packages/ui/src/features/browser-use/store/remoteBrowserNavigationStore.test.ts",
  "packages/ui/src/features/browser-use/hooks/remoteBrowserNavigationRestore.test.ts",
  "packages/ui/src/features/app-shell/remote-client/RemoteMobileHostBridge.test.ts",
  "packages/web/test/pairingCredentialStore.test.mjs",
  "packages/web/test/pairingFrames.test.mjs",
  "packages/web/test/pairingSockets.test.mjs",
];
const code = await new Promise((resolveExit, reject) => {
  const child = spawn(process.execPath, ["--import", "tsx", "--test", ...files], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, TSX_TSCONFIG_PATH: resolve(root, "packages/ui/tsconfig.json") },
  });
  child.once("error", reject);
  child.once("exit", (value) => resolveExit(value ?? 1));
});
process.exitCode = code;
