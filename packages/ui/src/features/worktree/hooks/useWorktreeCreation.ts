import { useCallback, useEffect, useRef, useState } from "react";
import type {
  WorktreeAttachRequest,
  WorktreeCreateRequest,
  WorktreeCreationOptions,
} from "@lcode/shared";
import type { WorktreeBinding } from "@lcode/services";
import { useServices } from "@/shared/hooks/useServices.js";
import { useWorktreePreparation } from "./useWorktreePreparation.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";

export function useWorktreeCreation(
  workspacePath: string,
  workspaceIdentity?: string,
  originalRequest?: WorktreeCreateRequest,
) {
  const { worktreeService } = useServices();
  const [options, setOptions] = useState<WorktreeCreationOptions>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<WorktreeBinding>();
  const [request, setRequest] = useState<WorktreeCreateRequest | WorktreeAttachRequest | undefined>(
    originalRequest,
  );
  const live = useRef(true);
  const admission = useRef(false);
  const progress = useWorktreePreparation(
    workspacePath,
    workspaceIdentity,
    request && !("checkoutPath" in request) ? request.requestId : undefined,
    undefined,
    pending,
  );
  const refresh = useCallback(async () => {
    setError(undefined);
    try {
      if (!worktreeService) throw new Error("Worktree service unavailable");
      const value = await worktreeService.getCreationOptions({ workspacePath, workspaceIdentity });
      if (live.current) setOptions(value);
    } catch (reason) {
      if (live.current) setError(getErrorMessage(reason));
    }
  }, [worktreeService, workspacePath, workspaceIdentity]);
  useEffect(() => {
    live.current = true;
    void refresh();
    return () => {
      live.current = false;
    };
  }, [refresh]);
  const submit = async (input: WorktreeCreateRequest | WorktreeAttachRequest, retry = false) => {
    if (!worktreeService || admission.current) return;
    admission.current = true;
    setPending(true);
    setError(undefined);
    try {
      if (!("checkoutPath" in input) && request?.requestId !== input.requestId) {
        const capabilities = await worktreeService.getCapabilities({
          workspacePath,
          workspaceIdentity,
        });
        input = {
          ...input,
          ...(capabilities.preparationDecisionsVersion
            ? { recoveryVersion: capabilities.preparationDecisionsVersion }
            : {}),
        };
      }
      setRequest(input);
      const binding =
        "checkoutPath" in input
          ? await worktreeService.attachWorkspace(input)
          : await worktreeService.createWorkspace({
              ...input,
              ...(retry ? { retrySetup: true } : {}),
            });
      useWorktreeLifecycleStore.getState().invalidate(workspacePath, workspaceIdentity);
      if (live.current) setResult(binding);
    } catch (reason) {
      useWorktreeLifecycleStore.getState().invalidate(workspacePath, workspaceIdentity);
      if (live.current) setError(getErrorMessage(reason));
    } finally {
      admission.current = false;
      if (live.current) setPending(false);
    }
  };
  const cancel = async () => {
    if (!worktreeService || !request || "checkoutPath" in request) return;
    try {
      await worktreeService.createWorkspace({ ...request, cancel: true });
      progress.refresh();
    } catch (reason) {
      if (live.current) setError(getErrorMessage(reason));
    }
  };
  return { options, error, pending, result, request, progress, refresh, submit, cancel };
}
