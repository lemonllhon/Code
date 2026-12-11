import { buildRemoteWorkspaceIdentity, replaceRemoteWorkspaceIdentityPath } from "@lcode/shared";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/shared/hooks/useWorkspaceServices.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
export type RuleDirectory = {
  workspacePath: string;
  memberId?: string;
  memberRoot?: string;
  source?: import("@lcode/shared").ProjectMemberSource;
  remoteSessionId?: string;
  workspaceIdentity?: string;
  label: string;
};

const environment = (identity?: string) =>
  identity ? (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity) : undefined;

export function useRuleDirectoryService(source: RuleDirectory) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const base = useBaseWorkspaceServices();
  const remoteEnvironment = environment(source.workspaceIdentity);
  const attachment = useRemoteWorkspaceSessionStore((state) =>
    remoteEnvironment
      ? Object.values(state.sessionsById).find(
          (session) =>
            (session.target
              ? buildRemoteWorkspaceIdentity("/", session.target)
              : environment(session.workspaceIdentity)) === remoteEnvironment &&
            (!source.remoteSessionId || session.sessionId === source.remoteSessionId) &&
            (source.source?.kind !== "remote" || session.deviceId === source.source.deviceId),
        )
      : undefined,
  );
  const resolution = useWorkspaceServicesResolution(
    source.workspacePath,
    attachment?.sessionId,
    source.workspaceIdentity,
    attachment?.target,
  );
  const unavailable = Boolean(
    remoteEnvironment &&
    (!attachment || !resolution.rpcReady || resolution.remoteSessionId !== attachment.sessionId),
  );
  const service = remoteEnvironment ? resolution.services.fileService : base.fileService;
  const device = attachment?.target
    ? formatRemoteWorkspaceTargetSubtitle(attachment.target)
    : (remoteEnvironment ?? t("localEnvironment"));
  return { service, unavailable, device };
}
