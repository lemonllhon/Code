import { useMemo, useRef } from "react";
import type { IServiceAccessor } from "@lcode/services";
import {
  buildProjectContextSnapshot,
  buildRemoteWorkspaceIdentity,
  findProjectDefinition,
  isProjectCombinationId,
  remoteDeviceAuthorityKey,
  replaceRemoteWorkspaceIdentityPath,
  resolveWorkspaceKey,
  type AppSettings,
  type IPlatformService,
  type RemoteTarget,
} from "@lcode/shared";
import { createRemoteTargetFromSnapshot } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { matchesDeviceRoute } from "@/features/remote-connection/model/remoteDeviceRoute.js";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { isSameWorkspaceTab } from "@/features/app-shell/store/tabWorkspaceIdentity.js";
import {
  bindRemoteWorkspaceIdentity,
  useRemoteWorkspaceSessionStore,
} from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { DesktopWorkspaceReconnect } from "@/features/remote-connection/hooks/windowWorkspaceReconnect.js";

export interface ProjectWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  localProjectId?: string;
}
interface Connection {
  sessionId: string;
  workspaceIdentity?: string;
  target?: RemoteTarget;
}
interface PreparationPorts {
  getSettings(): Promise<AppSettings>;
  loadCredential(key: string): Promise<string | null>;
  sessions(): readonly Connection[];
  bindings(): Readonly<Record<string, string>>;
  ownsTab?(target: ProjectWorkspaceTarget, sessionId: string): boolean;
  connect(
    target: RemoteTarget,
    requestId?: string,
    context?: Parameters<IPlatformService["connectRemote"]>[2],
  ): Promise<string>;
  dispose(sessionId: string): Promise<void>;
  retain(sessionId: string): void;
  bind(identity: string, sessionId: string): void;
  bindContext(context: {
    sessionId: string;
    workspacePath: string;
    workspaceIdentity: string;
  }): Promise<void>;
  reconnect: DesktopWorkspaceReconnect;
  isDesktop(): boolean;
}
class PreparationError extends Error {
  constructor(
    readonly messageId:
      | "project.open.deviceUnavailable"
      | "project.open.changed"
      | "project.open.routeConflict",
  ) {
    super(messageId);
  }
}
const authority = (identity: string) => replaceRemoteWorkspaceIdentityPath(identity, "/");
const definition = (settings: AppSettings, target: ProjectWorkspaceTarget) =>
  findProjectDefinition(
    settings.projectDefinitions?.projects ?? settings.localProjects,
    target.workspacePath,
    target.workspaceIdentity,
    target.localProjectId,
  );

/** 只合并用户显式打开期间的在途准备；连接和资源生命周期继续归 Root/Host，不保存业务队列。 */
export function createProjectWorkspacePreparation(ports: PreparationPorts) {
  const flights = new Map<string, { projectId?: string; pending: Promise<void> }>();
  const bindingSessions = new Set<string>();
  const prepare = async (target: ProjectWorkspaceTarget) => {
    const settings = await ports.getSettings();
    const project = definition(settings, target);
    const frozen = project ? JSON.stringify(project) : undefined;
    const context = project
      ? buildProjectContextSnapshot(settings, {
          ...target,
          projectCombinationId: isProjectCombinationId(target.localProjectId)
            ? target.localProjectId
            : undefined,
        })
      : null;
    const scopes = new Map<
      string,
      { workspacePath: string; workspaceIdentity: string; deviceId?: string }
    >();
    // 中文依据：origin 是会话运行位置，主要成员可能在另一端；两者需要的连接都必须先准备。
    if (target.workspaceIdentity)
      scopes.set(authority(target.workspaceIdentity)!, {
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
      });
    for (const member of context?.members ?? []) {
      if (!member.workspaceIdentity) continue;
      const key = authority(member.workspaceIdentity)!;
      const previous = scopes.get(key);
      scopes.set(key, {
        workspacePath: previous?.workspacePath ?? member.workspacePath,
        workspaceIdentity: previous?.workspaceIdentity ?? member.workspaceIdentity,
        deviceId: member.source?.kind === "remote" ? member.source.deviceId : previous?.deviceId,
      });
    }
    const created: string[] = [];
    const deviceRevisions = new Map<string, number>();
    let origin: Connection | undefined;
    let bindOriginContext = false;
    const matchesDevice = (session: Connection, key: string) =>
      session.target
        ? remoteDeviceAuthorityKey(session.target) === key
        : Boolean(session.workspaceIdentity && authority(session.workspaceIdentity) === key);
    const assertCurrent = async () => {
      const current = await ports.getSettings();
      if (
        (frozen !== undefined && JSON.stringify(definition(current, target)) !== frozen) ||
        [...deviceRevisions].some(
          ([id, revision]) =>
            current.remoteDevices?.devices.find((device) => device.id === id)?.revision !==
            revision,
        )
      )
        throw new PreparationError("project.open.changed");
    };
    try {
      for (const [key, scope] of scopes) {
        const profile = settings.remoteDevices?.devices.find((device) =>
          scope.deviceId
            ? device.id === scope.deviceId
            : authority(
                buildRemoteWorkspaceIdentity(scope.workspacePath, device.target as RemoteTarget),
              ) === key,
        );
        if (profile && remoteDeviceAuthorityKey(profile.target as RemoteTarget) !== key)
          throw new PreparationError("project.open.deviceUnavailable");
        if (profile) deviceRevisions.set(profile.id, profile.revision);
        const isOrigin = scope.workspaceIdentity === target.workspaceIdentity;
        // 桌面新绑定只认当前路由，已绑定项目保留原连接。手机目录不包含桌面代理参数。
        const canReuse = (session: Connection) =>
          !profile || !ports.isDesktop() || matchesDeviceRoute(session.target, profile.target);
        const find = () => {
          const sessions = ports.sessions().filter((session) => matchesDevice(session, key));
          if (!isOrigin) return sessions.find(canReuse);
          const bindings = ports.bindings();
          // 中文依据：真实 MessagePort 仅注册设备 target；项目绑定是索引事实，不是 session 的必填字段。
          const bound =
            sessions.find((session) => session.sessionId === bindings[scope.workspaceIdentity]) ??
            sessions.find((session) => session.workspaceIdentity === scope.workspaceIdentity);
          if (bound) {
            // 多个组合项目会共享主目录，只有已持有该连接的标签可继续使用旧路由。
            if (!canReuse(bound) && !ports.ownsTab?.(target, bound.sessionId))
              throw new PreparationError("project.open.routeConflict");
            return bound;
          }
          return sessions.find(
            (session) =>
              !session.workspaceIdentity &&
              canReuse(session) &&
              !Object.values(bindings).includes(session.sessionId) &&
              !bindingSessions.has(session.sessionId),
          );
        };
        let connection = find();
        if (!connection) {
          if (scope.deviceId && !profile)
            throw new PreparationError("project.open.deviceUnavailable");
          if (!ports.isDesktop() || !profile) {
            await ports.reconnect(scope.workspaceIdentity, {
              activateWorkspaceAfterReconnect: false,
              showErrorToast: false,
              throwOnFailure: true,
            });
            connection = find();
          } else {
            const snapshot = profile.target;
            const [password, privateKeyPassphrase] =
              snapshot.kind === "ssh"
                ? await Promise.all([
                    snapshot.passwordCredentialKey
                      ? ports.loadCredential(snapshot.passwordCredentialKey)
                      : null,
                    snapshot.privateKeyPassphraseCredentialKey
                      ? ports.loadCredential(snapshot.privateKeyPassphraseCredentialKey)
                      : null,
                  ])
                : [null, null];
            const id = await ports.connect(
              createRemoteTargetFromSnapshot(snapshot, { password, privateKeyPassphrase }),
              crypto.randomUUID(),
              {
                workspacePath: scope.workspacePath,
                workspaceIdentity: scope.workspaceIdentity,
                connectTrigger: "reconnect",
              },
            );
            created.push(id);
            // connect 返回前原 Root 已等待 ready ACK；按实际 sessionId 取连接，不能再要求它自带 identity。
            connection = ports
              .sessions()
              .find((session) => session.sessionId === id && canReuse(session));
          }
        }
        if (!connection) throw new PreparationError("project.open.deviceUnavailable");
        if (isOrigin) {
          origin = connection;
          bindOriginContext =
            ports.isDesktop() &&
            !created.includes(connection.sessionId) &&
            ports.bindings()[scope.workspaceIdentity] !== connection.sessionId &&
            connection.workspaceIdentity !== scope.workspaceIdentity;
          // 仅占用本次在途 bind，避免另一个项目同时改绑同一无归属 attachment；物理连接仍归 Host 复用。
          if (bindOriginContext) bindingSessions.add(connection.sessionId);
        }
      }
      await assertCurrent();
      if (origin && target.workspaceIdentity) {
        if (bindOriginContext) {
          await ports.bindContext({
            sessionId: origin.sessionId,
            workspacePath: target.workspacePath,
            workspaceIdentity: target.workspaceIdentity,
          });
          await assertCurrent();
        }
        const originSessionId = origin.sessionId;
        const originAuthority = authority(target.workspaceIdentity)!;
        if (
          !ports
            .sessions()
            .some(
              (session) =>
                session.sessionId === originSessionId && matchesDevice(session, originAuthority),
            )
        )
          throw new PreparationError("project.open.deviceUnavailable");
        if (ports.bindings()[target.workspaceIdentity] !== origin.sessionId)
          ports.bind(target.workspaceIdentity, origin.sessionId);
      }
      for (const id of created) ports.retain(id);
    } catch (error) {
      // 失败只能回收本次新建的 attachment；不能拆掉其它项目已经持有的连接。
      await Promise.allSettled(created.map((id) => ports.dispose(id)));
      throw error;
    } finally {
      if (bindOriginContext && origin) bindingSessions.delete(origin.sessionId);
    }
  };
  return function open(target: ProjectWorkspaceTarget): Promise<void> {
    const key = resolveWorkspaceKey(target);
    const previous = flights.get(key);
    // 同目录不同组合不能沿用上一项目的检查结果，仍需串行复核当前绑定。
    if (previous)
      return previous.projectId === target.localProjectId
        ? previous.pending
        : previous.pending.then(
            () => open(target),
            () => open(target),
          );
    const operation = prepare(target).finally(() => {
      flights.delete(key);
    });
    flights.set(key, { projectId: target.localProjectId, pending: operation });
    return operation;
  };
}

export function useProjectWorkspacePreparation(options: {
  services: IServiceAccessor;
  connect: PreparationPorts["connect"];
  dispose: PreparationPorts["dispose"];
  retain: PreparationPorts["retain"];
  reconnect: DesktopWorkspaceReconnect;
  bindContext: PreparationPorts["bindContext"];
  isDesktop: boolean;
}) {
  const { intl } = useLCodeIntl();
  const tabs = useTabStoreApi();
  const latest = useRef(options);
  latest.current = options;
  const prepare = useMemo(
    () =>
      createProjectWorkspacePreparation({
        getSettings: () => latest.current.services.settingService.get(),
        loadCredential: (key) => latest.current.services.credentialService.load(key),
        sessions: () => Object.values(useRemoteWorkspaceSessionStore.getState().sessionsById),
        bindings: () => useRemoteWorkspaceSessionStore.getState().sessionIdByWorkspaceIdentity,
        ownsTab: (target, sessionId) =>
          tabs
            .getState()
            .tabs.some(
              (tab) =>
                tab.kind === "workspace" &&
                tab.remoteSessionId === sessionId &&
                isSameWorkspaceTab(tab, target.workspacePath, target),
            ),
        connect: (...args) => latest.current.connect(...args),
        dispose: (id) => latest.current.dispose(id),
        retain: (id) => latest.current.retain(id),
        bind: bindRemoteWorkspaceIdentity,
        bindContext: (context) => latest.current.bindContext(context),
        reconnect: (...args) => latest.current.reconnect(...args),
        isDesktop: () => latest.current.isDesktop,
      }),
    [options.services, tabs],
  );
  return useMemo(
    () => async (target: ProjectWorkspaceTarget) => {
      try {
        await prepare(target);
      } catch (error) {
        throw error instanceof PreparationError
          ? new Error(intl.formatMessage({ id: error.messageId }))
          : error;
      }
    },
    [prepare, intl],
  );
}
