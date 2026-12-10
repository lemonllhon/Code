/* eslint-disable max-lines -- 远程连接向导的状态编排暂集中在同一组件，后续有独立拆分计划。 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createUuid, type RemoteTarget, type RemoteWorkspaceSessionEntry } from "@lcode/shared";
import {
  TID_SSH_CONNECT_TRIGGER,
  TID_SSH_DIALOG,
  TID_SSH_ERROR,
  TID_SSH_SUCCESS,
} from "@lcode/shared";
import { AlertTriangleIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog.js";
import { useCancelPendingRemoteConnection } from "@/features/remote-connection/hooks/useCancelPendingRemoteConnection.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useRemoteConnectionForm } from "@/features/remote-connection/hooks/useRemoteConnectionForm.js";
import { useRemoteConnectionLogs } from "@/features/remote-connection/hooks/useRemoteConnectionLogs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import {
  buildRemoteTarget,
  getRemoteWizardStepCopy,
  withDefaultRemoteResourcePackages,
} from "@/features/remote-connection/model/remoteConnectionWizard.js";
import {
  getRemoteConnectionCompletionDialogState,
  getRemoteConnectionDirectoryFailureState,
  isRemoteConnectionFlowActive,
  shouldResetRemoteConnectionOnOpen,
} from "@/features/remote-connection/model/remoteConnectionDialogState.js";
import { logger } from "@/shared/lib/logger.js";
import { startUserAction } from "@/shared/lib/userActionTelemetry.js";
import {
  RemoteConnectionConnectingStep,
  RemoteConnectionDirectoryStep,
  RemoteConnectionKindTabs,
  RemoteConnectionSettingsStep,
} from "./RemoteConnectionDialogContent.js";
import {
  RemoteConnectionWizardHeader,
  type RemoteWizardStep,
} from "./RemoteConnectionWizardChrome.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import type { VariantProps } from "class-variance-authority";

interface RemoteConnectionDialogProps {
  onConnect: (options: RemoteTarget, requestId?: string) => Promise<string>;
  onSelectProject: (sessionId: string, path: string, localWorkspacePath?: string) => Promise<void>;
  onCancelSession: (sessionId: string) => Promise<void>;
  onDeviceConnected?: (sessionId: string, target: RemoteTarget) => Promise<void>;
  localWorkspacePath?: string;
  trigger?: ReactNode;
  triggerVariant?: VariantProps<typeof buttonVariants>["variant"];
  triggerSize?: VariantProps<typeof buttonVariants>["size"];
  triggerClassName?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTriggerWhenClosed?: boolean;
  isWindowsDesktop?: boolean;
  remoteWorkspaceSessions?: RemoteWorkspaceSessionEntry[];
  onFlowActiveChange?: (active: boolean) => void;
  onFlowRequestIdChange?: (requestId: string | null) => void;
  preferredKind?: RemoteTarget["kind"];
  preferredWslDistro?: string;
  preferredTarget?: RemoteTarget;
  connectOnOpen?: boolean;
}

export function RemoteConnectionDialog({
  onConnect,
  onSelectProject,
  onCancelSession,
  onDeviceConnected,
  localWorkspacePath,
  trigger,
  triggerVariant = "outline",
  triggerSize = "sm",
  triggerClassName,
  open: controlledOpen,
  onOpenChange,
  hideTriggerWhenClosed = false,
  isWindowsDesktop = false,
  remoteWorkspaceSessions = [],
  onFlowActiveChange,
  onFlowRequestIdChange,
  preferredKind,
  preferredWslDistro,
  preferredTarget,
  connectOnOpen = false,
}: RemoteConnectionDialogProps) {
  const { intl } = useLCodeIntl();
  const confirmDialog = useConfirmDialog();
  const cancelPendingRemoteConnection = useCancelPendingRemoteConnection();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [validationMessage, setValidationMessage] = useState("");
  const [currentStep, setCurrentStep] = useState<RemoteWizardStep>("settings");
  const [connectedSessionId, setConnectedSessionId] = useState<string | null>(null);
  const connectedSessionIdRef = useRef(connectedSessionId);
  connectedSessionIdRef.current = connectedSessionId;
  const [connectingRequestId, setConnectingRequestId] = useState<string | null>(null);
  const activeConnectionRequestIdRef = useRef<string | null>(null);
  const [pendingRemoteTarget, setPendingRemoteTarget] = useState<RemoteTarget | null>(null);
  const [selectingDirectory, setSelectingDirectory] = useState(false);
  const selectingDirectoryRef = useRef(false);
  const { connectionLogs, resetConnectionLogs } = useRemoteConnectionLogs(connectingRequestId);
  const open = controlledOpen ?? uncontrolledOpen;
  const {
    kind,
    host,
    port,
    username,
    sshAuthMethod,
    sshProxySelection,
    assetInstallMode,
    password,
    privateKeyPath,
    privateKeyPassphrase,
    wslDistro,
    wslUser,
    dockerContainer,
    manualDockerContainer,
    sshConfigAliases,
    sshConfigAliasesLoading,
    sshConfigAliasesError,
    selectedSshConfigAlias,
    dockerAvailable,
    wslDistros,
    dockerContainers,
    availableKinds,
    setKind,
    setHost,
    setPort,
    setUsername,
    setSshAuthMethod,
    setSshProxySelection,
    setAssetInstallMode,
    setPassword,
    setPrivateKeyPath,
    setPrivateKeyPassphrase,
    setWslDistro,
    setWslUser,
    setDockerContainer,
    setManualDockerContainer,
    refreshDockerContainers,
    applySshConfigAlias,
    clearSelectedSshConfigAlias,
    currentRuntimeOptionsLoading,
    currentRuntimeOptionsError,
  } = useRemoteConnectionForm({
    open,
    isWindowsDesktop,
    preferredKind,
    preferredWslDistro,
    preferredTarget,
  });
  const directoryBrowserServices = useRemoteWorkspaceSessionStore((state) =>
    connectedSessionId ? (state.sessionsById[connectedSessionId]?.services ?? null) : null,
  );
  const baseServices = useBaseWorkspaceServices();
  const flowSnapshot = useMemo(
    () => ({
      currentStep,
      loading,
      connectedSessionId,
    }),
    [connectedSessionId, currentStep, loading],
  );
  const flowActive = isRemoteConnectionFlowActive(flowSnapshot);
  useEffect(() => {
    // 收起中的连接仍需要本次凭据；完成或取消后不在常驻表单内保留明文。
    if (!open && !flowActive) {
      setPassword("");
      setPrivateKeyPassphrase("");
    }
  }, [open, flowActive, setPassword, setPrivateKeyPassphrase]);

  useEffect(
    () => () => {
      const requestId = activeConnectionRequestIdRef.current;
      activeConnectionRequestIdRef.current = null;
      if (requestId) void cancelPendingRemoteConnection(requestId);
    },
    [cancelPendingRemoteConnection],
  );

  useEffect(() => {
    onFlowActiveChange?.(flowActive);
  }, [flowActive, onFlowActiveChange]);

  const updateConnectingRequestId = useCallback(
    (requestId: string | null) => {
      setConnectingRequestId(requestId);
      onFlowRequestIdChange?.(requestId);
    },
    [onFlowRequestIdChange],
  );

  const applyOpenState = (nextOpen: boolean) => {
    onOpenChange?.(nextOpen);
    if (controlledOpen === undefined) {
      setUncontrolledOpen(nextOpen);
    }
  };

  useEffect(() => {
    if (!connectedSessionId) return;
    return useRemoteWorkspaceSessionStore.subscribe((state, previous) => {
      if (
        connectedSessionIdRef.current !== connectedSessionId ||
        !previous.sessionsById[connectedSessionId] ||
        state.sessionsById[connectedSessionId]
      )
        return;
      // 设备管理可在目录弹窗收起时释放连接；同步结束本地流程，避免恢复到已失效的目录页。
      connectedSessionIdRef.current = null;
      setConnectedSessionId(null);
      setCurrentStep("settings");
      setPendingRemoteTarget(null);
      updateConnectingRequestId(null);
    });
  }, [connectedSessionId, updateConnectingRequestId]);

  const resetFeedback = () => {
    setError("");
    setValidationMessage("");
  };

  const resetDirectorySelectionState = useCallback(() => {
    selectingDirectoryRef.current = false;
    setSelectingDirectory(false);
  }, []);

  const handleCancelSession = useCallback(
    async (sessionId: string) => {
      try {
        await onCancelSession(sessionId);
      } catch (sessionError) {
        logger.warn("[SSHDialog] 释放未确认的远程 session 失败:", {
          sessionId,
          error: sessionError,
        });
      }
    },
    [onCancelSession],
  );

  const closeDialog = useCallback(
    (options?: { preserveSession?: boolean }) => {
      const sessionId = connectedSessionIdRef.current;
      const requestId = activeConnectionRequestIdRef.current;
      // 先使尝试失效再通知后端取消，防止取消的迟到结果重开弹窗或覆盖新连接。
      activeConnectionRequestIdRef.current = null;
      connectedSessionIdRef.current = null;
      if (!options?.preserveSession && sessionId) {
        void handleCancelSession(sessionId);
      } else if (!options?.preserveSession && requestId) {
        void cancelPendingRemoteConnection(requestId);
      }
      resetFeedback();
      setLoading(false);
      resetDirectorySelectionState();
      resetConnectionLogs();
      setCurrentStep("settings");
      setConnectedSessionId(null);
      setPendingRemoteTarget(null);
      updateConnectingRequestId(null);
      applyOpenState(false);
    },
    [
      cancelPendingRemoteConnection,
      connectedSessionId,
      handleCancelSession,
      resetDirectorySelectionState,
      updateConnectingRequestId,
    ],
  );
  // 确认框等待期间连接可能已完成；确认后必须释放最新 session，不能执行旧 render 的关闭快照。
  const closeDialogRef = useRef(closeDialog);
  closeDialogRef.current = closeDialog;

  const confirmRemoteFlowDiscard = useCallback(async () => {
    if (currentStep === "connecting" && loading) {
      return confirmDialog({
        title: intl.formatMessage({ id: "remote.connectingConfirmTitle" }),
        description: intl.formatMessage({
          id: "remote.connectingConfirmDescription",
        }),
        confirmLabel: intl.formatMessage({ id: "remote.stopConnecting" }),
        cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      });
    }
    if (!connectedSessionId) {
      return true;
    }
    return confirmDialog({
      title: intl.formatMessage({ id: "remote.connectedConfirmTitle" }),
      description: intl.formatMessage({
        id: "remote.connectedConfirmDescription",
      }),
      confirmLabel: intl.formatMessage({ id: "remote.leaveConnectedSession" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
    });
  }, [confirmDialog, connectedSessionId, currentStep, intl, loading]);

  const handleCloseRequest = useCallback(async () => {
    const confirmed = await confirmRemoteFlowDiscard();
    if (!confirmed) {
      return;
    }
    closeDialogRef.current();
  }, [confirmRemoteFlowDiscard]);

  const startRemoteConnection = async (target: RemoteTarget) => {
    const nextTarget = withDefaultRemoteResourcePackages(target);

    if (activeConnectionRequestIdRef.current) {
      return;
    }

    // React loading 尚未提交时也必须拦住重复点击；ref 只关联当前尝试，不持有远端业务状态。
    const requestId = createUuid();
    activeConnectionRequestIdRef.current = requestId;
    setPendingRemoteTarget(nextTarget);
    setLoading(true);
    updateConnectingRequestId(requestId);
    resetFeedback();
    resetConnectionLogs();
    setCurrentStep("connecting");
    const trace = startUserAction({
      featureId: "workspace.remote.lifecycle",
      action: "connect",
      trigger: "button",
      workspaceKind: "remote",
      remoteKind: nextTarget.kind,
    });
    try {
      // 保存失败时复用已经握手的 attachment，重试保存不能重复部署或新建连接。
      const sessionId = connectedSessionIdRef.current ?? (await onConnect(nextTarget, requestId));
      if (activeConnectionRequestIdRef.current !== requestId) {
        trace.cancel();
        await handleCancelSession(sessionId);
        return;
      }
      const completionState = getRemoteConnectionCompletionDialogState("success");
      setConnectedSessionId(sessionId);
      connectedSessionIdRef.current = sessionId;
      if (onDeviceConnected) {
        await onDeviceConnected(sessionId, nextTarget);
        if (activeConnectionRequestIdRef.current !== requestId) {
          trace.cancel();
          return;
        }
        connectedSessionIdRef.current = null;
        setConnectedSessionId(null);
        setPendingRemoteTarget(null);
        setCurrentStep("settings");
        updateConnectingRequestId(null);
        applyOpenState(false);
        trace.complete({ resultSource: "platform_result" });
        return;
      }
      setCurrentStep(completionState.step);
      applyOpenState(completionState.open);
      trace.complete({ resultSource: "platform_result" });
    } catch (connectError) {
      if (activeConnectionRequestIdRef.current !== requestId) {
        trace.cancel();
        return;
      }
      const completionState = getRemoteConnectionCompletionDialogState("error");
      const errorMessage = getErrorMessage(connectError);
      setError(errorMessage);
      setCurrentStep(completionState.step);
      applyOpenState(completionState.open);
      trace.fail({ failureStage: "remote_connect" });
    } finally {
      if (activeConnectionRequestIdRef.current === requestId) {
        activeConnectionRequestIdRef.current = null;
        setLoading(false);
      }
    }
  };

  const handleConnect = async () => {
    if (loading) {
      // React 还没来得及把按钮置 disabled 时，快速重复点击会启动多个 SSH host process。
      // 这里在事件入口再做一次并发保护，避免同一个 dialog 产生多条部署流并把上传进度混在一起。
      return;
    }

    const { target: nextTarget, errorMessage } = buildRemoteTarget(intl, {
      kind,
      host,
      port,
      username,
      sshAuthMethod,
      sshProxySelection,
      assetInstallMode,
      password,
      privateKeyPath,
      privateKeyPassphrase,
      selectedSshConfigAlias,
      wslDistro,
      wslUser,
      dockerContainer,
      manualDockerContainer,
    });
    if (!nextTarget) {
      // 必填项缺失属于表单校验，不应该和真实连接失败共用 destructive 错误样式。
      // 这里单独落到 settings 步骤内的 warning 提示，用户能更快理解是“缺少输入”而不是“连接出错”。
      setValidationMessage(errorMessage ?? "Connection failed");
      return;
    }

    resetFeedback();
    setPendingRemoteTarget(nextTarget);
    await startRemoteConnection(nextTarget);
  };

  const handleStartPendingRemoteConnection = useCallback(() => {
    if (!pendingRemoteTarget) {
      void handleConnect();
      return;
    }

    void startRemoteConnection(pendingRemoteTarget);
  }, [handleConnect, pendingRemoteTarget, startRemoteConnection]);

  const handleBackToConnection = useCallback(async () => {
    if (!connectedSessionId) {
      return;
    }

    resetFeedback();
    try {
      await onCancelSession(connectedSessionId);
      setConnectedSessionId(null);
      connectedSessionIdRef.current = null;
      updateConnectingRequestId(null);
      resetConnectionLogs();
      setCurrentStep("settings");
    } catch (sessionError) {
      setError(getErrorMessage(sessionError));
    }
  }, [connectedSessionId, onCancelSession, updateConnectingRequestId]);

  const handleSelectDirectory = useCallback(
    async (path: string) => {
      if (!connectedSessionId || selectingDirectoryRef.current) {
        return;
      }

      // 选中远程目录后还要做 realpath、provider 同步、session 持久化和任务列表刷新。
      // 这些异步步骤之前没有独立的提交中状态，用户会看到按钮无响应；这里在入口设置状态并用 ref 防重复提交。
      selectingDirectoryRef.current = true;
      setSelectingDirectory(true);
      resetFeedback();
      try {
        await onSelectProject(connectedSessionId, path, localWorkspacePath);
        resetConnectionLogs();
        setCurrentStep("settings");
        setConnectedSessionId(null);
        setPendingRemoteTarget(null);
        updateConnectingRequestId(null);
        applyOpenState(false);
      } catch (selectionError) {
        const failureState = getRemoteConnectionDirectoryFailureState({
          connectedSessionId,
          // 事件处理器只在失败时读取一次最新 snapshot，避免为了回调判断新增重复 Zustand 订阅。
          sessionStillRegistered: Boolean(
            useRemoteWorkspaceSessionStore.getState().sessionsById[connectedSessionId],
          ),
        });
        if (!failureState.connectedSessionId) {
          setConnectedSessionId(null);
          setCurrentStep(failureState.step);
          updateConnectingRequestId(null);
        }
        setError(getErrorMessage(selectionError));
      } finally {
        resetDirectorySelectionState();
      }
    },
    [
      connectedSessionId,
      localWorkspacePath,
      onSelectProject,
      resetDirectorySelectionState,
      updateConnectingRequestId,
    ],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      if (shouldResetRemoteConnectionOnOpen(flowSnapshot)) {
        resetFeedback();
        resetConnectionLogs();
        setCurrentStep("settings");
        setPendingRemoteTarget(null);
      }
      applyOpenState(true);
      return;
    }

    void handleCloseRequest();
  };

  const startConnectionRef = useRef(startRemoteConnection);
  startConnectionRef.current = startRemoteConnection;
  const autoStartedTargetRef = useRef<RemoteTarget | null>(null);
  useEffect(() => {
    if (
      !open ||
      !preferredTarget ||
      !connectOnOpen ||
      autoStartedTargetRef.current === preferredTarget
    )
      return;
    // 从设备打开目录同样走原连接 owner，新 logical session 的取消不影响原项目 attachment。
    autoStartedTargetRef.current = preferredTarget;
    void startConnectionRef.current(preferredTarget);
  }, [open, preferredTarget, connectOnOpen]);

  const stepCopy = getRemoteWizardStepCopy(intl, currentStep, kind);

  return (
    <>
      {!hideTriggerWhenClosed ? (
        <Button
          type="button"
          variant={triggerVariant}
          size={triggerSize}
          onClick={() => {
            if (shouldResetRemoteConnectionOnOpen(flowSnapshot)) {
              resetFeedback();
              resetConnectionLogs();
              setCurrentStep("settings");
              setPendingRemoteTarget(null);
            }
            applyOpenState(true);
          }}
          data-testid={TID_SSH_CONNECT_TRIGGER}
          className={triggerClassName}
        >
          {trigger ?? intl.formatMessage({ id: "remote.trigger" })}
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          showCloseButton={false}
          className="h-[calc(100dvh-1rem)] max-h-168 w-[calc(100vw-1rem)] max-w-2xl overflow-hidden rounded-2xl p-0 md:h-[calc(100vh-6rem)]"
        >
          <div
            data-testid={TID_SSH_DIALOG}
            className="flex h-full min-h-0 flex-col overflow-hidden md:flex-row"
          >
            <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-hidden p-4 sm:gap-4 sm:p-6">
              <DialogHeader className="space-y-2">
                <RemoteConnectionWizardHeader
                  title={stepCopy.title}
                  description={
                    currentStep !== "settings" && pendingRemoteTarget
                      ? formatRemoteWorkspaceTargetSubtitle(pendingRemoteTarget)
                      : stepCopy.description
                  }
                  onMinimize={
                    flowActive
                      ? () => {
                          // 连接慢时用户只能关闭弹窗，关闭会取消 pending 连接并丢失当前步骤。
                          // 这里把“收起”明确拆成仅隐藏 dialog，不重置状态、不取消后台连接，后续入口可恢复到当前步骤。
                          applyOpenState(false);
                        }
                      : undefined
                  }
                  onClose={() => {
                    // 关闭和收起的语义不同。关闭仍走确认和取消逻辑，避免已连接但未选目录的 session 泄漏。
                    void handleCloseRequest();
                  }}
                />
              </DialogHeader>

              {error && currentStep !== "connecting" ? (
                <div
                  data-testid={TID_SSH_ERROR}
                  // 远程连接的错误提示以前直接拼接颜色 token，和全局状态反馈样式不一致。
                  // 这里统一改成 destructive 语义色对，避免 SSH/Docker 两种模式出现不同的错误视觉。
                  className="flex items-start gap-3 rounded-xl bg-destructive px-4 py-3 text-ui-base text-destructive-foreground"
                >
                  <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                  {error}
                </div>
              ) : null}

              <div className="w-full min-h-0 flex-1">
                {currentStep === "settings" ? (
                  <RemoteConnectionKindTabs
                    kind={kind}
                    availableKinds={availableKinds}
                    onKindChange={(value) => {
                      resetFeedback();
                      setKind(value);
                    }}
                  >
                    <RemoteConnectionSettingsStep
                      kind={kind}
                      host={host}
                      port={port}
                      username={username}
                      sshAuthMethod={sshAuthMethod}
                      sshProxySelection={sshProxySelection}
                      onSshProxySelectionChange={setSshProxySelection}
                      assetInstallMode={assetInstallMode}
                      password={password}
                      privateKeyPath={privateKeyPath}
                      privateKeyPassphrase={privateKeyPassphrase}
                      wslDistro={wslDistro}
                      wslUser={wslUser}
                      wslDistros={wslDistros}
                      dockerContainer={dockerContainer}
                      manualDockerContainer={manualDockerContainer}
                      dockerContainers={dockerContainers}
                      dockerAvailable={dockerAvailable}
                      sshConfigAliases={sshConfigAliases}
                      sshConfigAliasesLoading={sshConfigAliasesLoading}
                      sshConfigAliasesError={sshConfigAliasesError}
                      selectedSshConfigAlias={selectedSshConfigAlias}
                      currentRuntimeOptionsLoading={currentRuntimeOptionsLoading}
                      currentRuntimeOptionsError={currentRuntimeOptionsError}
                      remoteWorkspaceSessions={remoteWorkspaceSessions}
                      validationMessage={validationMessage}
                      loading={loading}
                      onBack={() => closeDialog()}
                      onHostChange={setHost}
                      onPortChange={setPort}
                      onUsernameChange={setUsername}
                      onSshAuthMethodChange={setSshAuthMethod}
                      onAssetInstallModeChange={setAssetInstallMode}
                      onPasswordChange={setPassword}
                      onPrivateKeyPathChange={setPrivateKeyPath}
                      onPrivateKeyPassphraseChange={setPrivateKeyPassphrase}
                      onWslDistroChange={setWslDistro}
                      onWslUserChange={setWslUser}
                      onDockerContainerChange={setDockerContainer}
                      onManualDockerContainerChange={setManualDockerContainer}
                      onDockerContainersRefresh={refreshDockerContainers}
                      onApplySshConfigAlias={applySshConfigAlias}
                      onClearSelectedSshConfigAlias={clearSelectedSshConfigAlias}
                      onConnect={() => {
                        void handleConnect();
                      }}
                    />
                  </RemoteConnectionKindTabs>
                ) : null}

                {currentStep === "connecting" ? (
                  <RemoteConnectionConnectingStep
                    kind={kind}
                    logs={connectionLogs}
                    errorMessage={error}
                    loading={loading}
                    onMinimize={() => applyOpenState(false)}
                    onCancel={() => {
                      void handleCloseRequest();
                    }}
                    onBack={() => {
                      void (async () => {
                        const confirmed = await confirmRemoteFlowDiscard();
                        if (!confirmed) {
                          return;
                        }

                        if (loading) {
                          const requestId = activeConnectionRequestIdRef.current;
                          activeConnectionRequestIdRef.current = null;
                          if (requestId) void cancelPendingRemoteConnection(requestId);
                          setLoading(false);
                        }
                        const sessionId = connectedSessionIdRef.current;
                        connectedSessionIdRef.current = null;
                        setConnectedSessionId(null);
                        if (sessionId) await handleCancelSession(sessionId);
                        resetFeedback();
                        updateConnectingRequestId(null);
                        setCurrentStep("settings");
                      })();
                    }}
                    onRetry={() => {
                      handleStartPendingRemoteConnection();
                    }}
                  />
                ) : null}

                {currentStep === "directory" ? (
                  <div data-testid={TID_SSH_SUCCESS} className="h-full">
                    <RemoteConnectionDirectoryStep
                      services={directoryBrowserServices}
                      remoteTarget={pendingRemoteTarget}
                      localSkillSyncService={baseServices.skillSyncService}
                      remoteSkillSyncService={directoryBrowserServices?.skillSyncService ?? null}
                      localMcpSyncService={baseServices.mcpSyncService}
                      remoteMcpSyncService={directoryBrowserServices?.mcpSyncService ?? null}
                      localPluginSyncService={baseServices.pluginSyncService}
                      remotePluginSyncService={directoryBrowserServices?.pluginSyncService ?? null}
                      localLCodeAgentService={baseServices.lcodeAgentService}
                      remoteLCodeAgentService={directoryBrowserServices?.lcodeAgentService ?? null}
                      localWorkspacePath={localWorkspacePath}
                      selecting={selectingDirectory}
                      onSelect={(path) => {
                        void handleSelectDirectory(path);
                      }}
                      onBack={() => {
                        void (async () => {
                          const confirmed = await confirmRemoteFlowDiscard();
                          if (!confirmed) {
                            return;
                          }

                          await handleBackToConnection();
                        })();
                      }}
                      onCancel={() => {
                        void handleCloseRequest();
                      }}
                      onSkillsSynced={async () => undefined}
                      onMcpSynced={async () => undefined}
                      onPluginsSynced={async () => undefined}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export const SSHDialog = RemoteConnectionDialog;
