/* eslint-disable max-lines -- 远端 workspace 历史集中维护持久化、凭据和 MCP 路径映射元数据，拆分会扩大恢复链路回归面。 */
import type {
  AppSettings,
  PersistedWorkspaceSessionEntry,
  RemoteTarget,
  RemoteTargetSnapshot,
  RemoteWorkspaceSessionEntry,
} from "@lcode/shared";
import { buildSshConnectionKey, createUuid, stripRemoteTargetSecrets } from "@lcode/shared";
import type { WindowTabState } from "@/features/app-shell/store/tabStore.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { readSshProxySelection, sshProxyFields } from "./sshProxyMode.js";

const REMOTE_WORKSPACE_SESSION_LIMIT = 20;

export interface RemoteWorkspaceSessionMutation {
  entry: RemoteWorkspaceSessionEntry;
  previousEntry: RemoteWorkspaceSessionEntry | null;
  credentialsToSave: {
    key: string;
    value: string;
  }[];
}

interface RemoteWorkspaceSessionChange {
  nextRemoteSessions: RemoteWorkspaceSessionEntry[];
  credentialKeysToDelete: string[];
}

export interface LoadedSshCredentials {
  source?: Extract<RemoteTargetSnapshot, { kind: "ssh" }>;
  password: string | null;
  privateKeyPassphrase: string | null;
}

export function collectRemoteWorkspaceCredentialKeys(
  entries: readonly { target: RemoteTargetSnapshot }[],
): Set<string> {
  const keys = new Set<string>();
  for (const { target } of entries) {
    if (target.kind !== "ssh") continue;
    if (target.passwordCredentialKey) keys.add(target.passwordCredentialKey);
    if (target.privateKeyPassphraseCredentialKey)
      keys.add(target.privateKeyPassphraseCredentialKey);
  }
  return keys;
}

export function hasRemoteWorkspaceIdentity(entry: {
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  workspaceIdentity?: string;
}): boolean {
  return Boolean(entry.remoteSessionId || entry.remoteTarget || entry.workspaceIdentity);
}

type WslRemoteTargetLike = Extract<RemoteTarget | RemoteTargetSnapshot, { kind: "wsl" }>;

function getWslRemoteTargetUser(target: WslRemoteTargetLike): string | undefined {
  return target.user?.trim() || undefined;
}

function formatWslRemoteTargetAuthority(target: WslRemoteTargetLike): string {
  const user = getWslRemoteTargetUser(target);
  if (target.distro) {
    return user ? `wsl:${target.distro}:${user}` : `wsl:${target.distro}`;
  }

  return user ? `wsl:default:${user}` : "wsl";
}

export function formatRemoteWorkspaceTargetSubtitle(
  target: RemoteTarget | RemoteTargetSnapshot,
): string {
  switch (target.kind) {
    case "ssh":
      return `SSH · ${target.username}@${target.host}${target.port ? `:${target.port}` : ""}`;
    case "wsl": {
      const user = getWslRemoteTargetUser(target);
      return ["WSL", target.distro, user].filter(Boolean).join(" · ");
    }
    case "docker":
      return `Docker · ${target.container}`;
  }
}

export function formatRemoteWorkspaceHeaderHostLabel(
  target: RemoteTarget | RemoteTargetSnapshot,
): string {
  switch (target.kind) {
    case "ssh":
      return target.port && target.port !== 22 ? `${target.host}:${target.port}` : target.host;
    case "wsl":
      return formatWslRemoteTargetAuthority(target);
    case "docker":
      return `docker:${target.container}`;
  }
}

export function formatRemoteWorkspaceDisplayLabel(
  label: string,
  target?: RemoteTarget | RemoteTargetSnapshot,
): string {
  if (target?.kind !== "ssh") {
    return label;
  }

  const sshConfigAlias = target.sshConfigAlias?.trim();
  return sshConfigAlias ? `${label} [SSH: ${sshConfigAlias}]` : label;
}

function normalizeWorkspacePathForIdentity(path: string): string {
  // 远程目录可能出现符号链接别名（例如 /dev 与 /home/dev）。
  // 身份计算前统一做分隔符归一化与收尾斜杠清理，避免同一路径文本噪声导致身份漂移。
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.length > 0 ? normalized : "/";
}

function getRemoteWorkspaceAuthorityKey(target: RemoteTarget | RemoteTargetSnapshot): string {
  switch (target.kind) {
    case "ssh": {
      const normalizedHost = target.host.trim().toLowerCase();
      const normalizedUsername = target.username.trim();
      const normalizedPort = target.port ?? 22;
      return ["ssh", normalizedHost, normalizedPort, normalizedUsername].join(":");
    }
    case "wsl": {
      // WSL 默认用户与 root/其他显式用户的文件权限边界不同，
      // workspace identity 必须区分显式 user，避免 session、缓存和队列串用。
      const user = getWslRemoteTargetUser(target);
      const base = ["wsl", target.distro ?? "default"];
      return user ? [...base, user].join(":") : base.join(":");
    }
    case "docker":
      return ["docker", target.container].join(":");
  }
}

export function buildRemoteWorkspaceIdentity(
  workspacePath: string,
  target: RemoteTarget | RemoteTargetSnapshot,
): string {
  const authority = getRemoteWorkspaceAuthorityKey(target);
  const normalizedPath = normalizeWorkspacePathForIdentity(workspacePath);
  return `remote:${authority}:${normalizedPath}`;
}

export function resolveRemoteWorkspaceSessionIdentity(
  entry: Pick<RemoteWorkspaceSessionEntry, "workspacePath" | "target" | "workspaceIdentity">,
): string {
  return (
    entry.workspaceIdentity?.trim() ||
    buildRemoteWorkspaceIdentity(entry.workspacePath, entry.target)
  );
}

export function buildWorkspaceSessionKey(entry: {
  workspacePath: string;
  workspaceIdentity?: string;
}): string {
  return entry.workspaceIdentity?.trim() || entry.workspacePath;
}

function normalizeOptionalPath(path: string | undefined): string | undefined {
  const trimmed = path?.trim();
  return trimmed ? trimmed : undefined;
}

function createRemoteTargetSnapshot(
  workspaceKey: string,
  target: RemoteTarget,
  loaded?: LoadedSshCredentials,
): RemoteTargetSnapshot {
  switch (target.kind) {
    case "ssh": {
      // 只有本次连接实际读取且仍匹配的凭据才能复用。旧历史和设备档案可能共用键，
      // 新输入必须写入独立键，避免取消或持久化失败后原引用仍被改写。
      const reusable =
        loaded?.source &&
        buildSshConnectionKey(loaded.source) === buildSshConnectionKey(target) &&
        (target.password ?? null) === loaded.password &&
        (target.privateKeyPassphrase ?? null) === loaded.privateKeyPassphrase
          ? loaded.source
          : undefined;
      return {
        kind: "ssh",
        host: target.host,
        ...sshProxyFields(readSshProxySelection(target)),
        port: target.port,
        username: target.username,
        ...(target.sshConfigAlias?.trim() ? { sshConfigAlias: target.sshConfigAlias.trim() } : {}),
        assetInstallMode: target.assetInstallMode,
        privateKeyPath: target.privateKeyPath,
        passwordCredentialKey: target.password
          ? reusable?.passwordCredentialKey ||
            `remote-workspace:${workspaceKey}:password:${createUuid()}`
          : undefined,
        privateKeyPassphraseCredentialKey: target.privateKeyPassphrase
          ? reusable?.privateKeyPassphraseCredentialKey ||
            `remote-workspace:${workspaceKey}:private-key-passphrase:${createUuid()}`
          : undefined,
      };
    }
    case "wsl": {
      const user = target.user?.trim();
      return {
        kind: "wsl",
        distro: target.distro,
        ...(user ? { user } : {}),
      };
    }
    case "docker":
      return {
        kind: "docker",
        container: target.container,
      };
  }
}

export function createRemoteTargetFromSnapshot(
  snapshot: RemoteTargetSnapshot,
  credentials: {
    password: string | null;
    privateKeyPassphrase: string | null;
  },
): RemoteTarget {
  switch (snapshot.kind) {
    case "ssh":
      return {
        kind: "ssh",
        host: snapshot.host,
        ...sshProxyFields(readSshProxySelection(snapshot)),
        port: snapshot.port,
        username: snapshot.username,
        ...(snapshot.sshConfigAlias ? { sshConfigAlias: snapshot.sshConfigAlias } : {}),
        ...(snapshot.assetInstallMode ? { assetInstallMode: snapshot.assetInstallMode } : {}),
        ...(snapshot.privateKeyPath ? { privateKeyPath: snapshot.privateKeyPath } : {}),
        ...(credentials.password ? { password: credentials.password } : {}),
        ...(credentials.privateKeyPassphrase
          ? { privateKeyPassphrase: credentials.privateKeyPassphrase }
          : {}),
      };
    case "wsl":
      return {
        kind: "wsl",
        distro: snapshot.distro,
        ...(snapshot.user ? { user: snapshot.user } : {}),
      };
    case "docker":
      return {
        kind: "docker",
        container: snapshot.container,
      };
  }
}

function diffRemoteWorkspaceSessions(
  sessions: readonly RemoteWorkspaceSessionEntry[],
  nextRemoteSessions: RemoteWorkspaceSessionEntry[],
): RemoteWorkspaceSessionChange {
  // 历史迁移和同主机的多个项目可能共用凭据，只有最后一个引用消失后才能回收。
  const unused = collectRemoteWorkspaceCredentialKeys(sessions);
  for (const key of collectRemoteWorkspaceCredentialKeys(nextRemoteSessions)) unused.delete(key);
  return { nextRemoteSessions, credentialKeysToDelete: [...unused] };
}

export function mergeRemoteWorkspaceSessionMutation(
  sessions: readonly RemoteWorkspaceSessionEntry[],
  { entry, previousEntry }: RemoteWorkspaceSessionMutation,
): RemoteWorkspaceSessionChange | null {
  const key = resolveRemoteWorkspaceSessionIdentity(entry);
  const current =
    sessions.find((item) => resolveRemoteWorkspaceSessionIdentity(item) === key) ?? null;
  // 同一条目已经移除或换代时丢弃迟到结果；兄弟项目仅改变数组，不改变本条目的引用。
  if (current !== previousEntry) return null;
  const next = [
    entry,
    ...sessions.filter((item) => resolveRemoteWorkspaceSessionIdentity(item) !== key),
  ]
    .sort((left, right) => right.lastOpenedAt - left.lastOpenedAt)
    .slice(0, REMOTE_WORKSPACE_SESSION_LIMIT);
  return diffRemoteWorkspaceSessions(sessions, next);
}

export function removeRemoteWorkspaceSessionEntries(
  sessions: readonly RemoteWorkspaceSessionEntry[],
  workspaceKeys: readonly string[],
): RemoteWorkspaceSessionChange {
  const keys = new Set(workspaceKeys.map((key) => key.trim()).filter(Boolean));
  return diffRemoteWorkspaceSessions(
    sessions,
    sessions.filter((item) => !keys.has(buildWorkspaceSessionKey(item))),
  );
}

export function buildRemoteWorkspaceSessionMutation(params: {
  remoteSessions: RemoteWorkspaceSessionEntry[];
  workspacePath: string;
  localWorkspacePath?: string;
  workspaceIdentity?: string;
  target: RemoteTarget;
  lastConnectionStatus: RemoteWorkspaceSessionEntry["lastConnectionStatus"];
  lastConnectionError?: string;
  touchOpenedAt: boolean;
  loadedCredentials?: LoadedSshCredentials;
}): RemoteWorkspaceSessionMutation {
  const workspaceKey = resolveRemoteWorkspaceSessionIdentity(params);
  const currentEntry =
    params.remoteSessions.find(
      (item) => resolveRemoteWorkspaceSessionIdentity(item) === workspaceKey,
    ) ?? null;
  const nextSnapshot =
    params.lastConnectionStatus === "failed"
      ? (currentEntry?.target ??
        createRemoteTargetSnapshot(workspaceKey, stripRemoteTargetSecrets(params.target)))
      : createRemoteTargetSnapshot(workspaceKey, params.target, params.loadedCredentials);
  const localWorkspacePath = normalizeOptionalPath(
    params.localWorkspacePath ?? currentEntry?.localWorkspacePath,
  );
  const nextEntry: RemoteWorkspaceSessionEntry = {
    kind: "remote",
    workspacePath: params.workspacePath,
    // filesystem MCP 同步需要用“本机 workspace -> 远端 workspace”映射。
    // 远端历史之前只保存远端路径，已连接后的 Settings/Header 入口无法再恢复本机基准路径。
    ...(localWorkspacePath ? { localWorkspacePath } : {}),
    workspaceIdentity: workspaceKey,
    target: nextSnapshot,
    lastOpenedAt: params.touchOpenedAt ? Date.now() : (currentEntry?.lastOpenedAt ?? Date.now()),
    lastConnectionStatus: params.lastConnectionStatus,
    lastConnectionError:
      params.lastConnectionStatus === "failed"
        ? (params.lastConnectionError ?? currentEntry?.lastConnectionError)
        : undefined,
  };
  const credentialsToSave: { key: string; value: string }[] = [];
  // 失败时沿用历史快照，不能把本轮尝试（包括兄弟项目提供）的值写回旧引用。
  if (params.lastConnectionStatus === "failed") {
    return { entry: nextEntry, previousEntry: currentEntry, credentialsToSave };
  }

  if (
    params.target.kind === "ssh" &&
    nextSnapshot.kind === "ssh" &&
    params.target.password &&
    nextSnapshot.passwordCredentialKey &&
    nextSnapshot.passwordCredentialKey !== params.loadedCredentials?.source?.passwordCredentialKey
  ) {
    credentialsToSave.push({
      key: nextSnapshot.passwordCredentialKey,
      value: params.target.password,
    });
  }

  if (
    params.target.kind === "ssh" &&
    nextSnapshot.kind === "ssh" &&
    params.target.privateKeyPassphrase &&
    nextSnapshot.privateKeyPassphraseCredentialKey &&
    nextSnapshot.privateKeyPassphraseCredentialKey !==
      params.loadedCredentials?.source?.privateKeyPassphraseCredentialKey
  ) {
    credentialsToSave.push({
      key: nextSnapshot.privateKeyPassphraseCredentialKey,
      value: params.target.privateKeyPassphrase,
    });
  }

  return {
    entry: nextEntry,
    previousEntry: currentEntry,
    credentialsToSave,
  };
}

export function buildPersistedWorkspaceSessionEntries(
  tabs: WindowTabState[],
  remoteSessionsByWorkspaceKey: ReadonlyMap<string, RemoteWorkspaceSessionEntry>,
): PersistedWorkspaceSessionEntry[] {
  return tabs.reduce<PersistedWorkspaceSessionEntry[]>((entries, tab) => {
    if (!isWorkspaceTab(tab)) {
      return entries;
    }

    if (hasRemoteWorkspaceIdentity(tab)) {
      const workspaceKey = buildWorkspaceSessionKey(tab);
      const remoteEntry = remoteSessionsByWorkspaceKey.get(workspaceKey);

      // lastWorkspaceSession 现在是远端 workspace 的唯一持久化来源。
      // 如果这里因为 tab 断连就把 remote 项漏掉，下次启动会直接丢失“手动重连”的入口。
      // 因此只要当前 tab 具有远端身份，就必须写回完整 remote 条目。
      if (!remoteEntry) {
        return entries;
      }

      entries.push({ ...remoteEntry, localProjectId: tab.localProjectId });
      return entries;
    }

    entries.push({
      kind: "local",
      workspacePath: tab.workspacePath,
      ...(tab.workspacePurpose ? { workspacePurpose: tab.workspacePurpose } : {}),
      ...(tab.localProjectId ? { localProjectId: tab.localProjectId } : {}),
    });
    return entries;
  }, []);
}

export function readPersistedWorkspaceSessionEntries(
  settings: Pick<AppSettings, "lastWorkspaceSession">,
): PersistedWorkspaceSessionEntry[] {
  return settings.lastWorkspaceSession ?? [];
}

export function getRemoteWorkspaceSessionEntries(
  settings: Pick<AppSettings, "lastWorkspaceSession">,
): RemoteWorkspaceSessionEntry[] {
  return (settings.lastWorkspaceSession ?? []).flatMap((entry) =>
    // 旧快照未存 identity；侧栏与历史 owner 必须在同一读取边界补齐，避免显示身份与移除 key 不一致。
    entry.kind === "remote"
      ? [{ ...entry, workspaceIdentity: resolveRemoteWorkspaceSessionIdentity(entry) }]
      : [],
  );
}

export function buildRemoteWorkspaceSessionEntryMap(
  entries: readonly RemoteWorkspaceSessionEntry[],
): Map<string, RemoteWorkspaceSessionEntry> {
  return new Map(entries.map((entry) => [buildWorkspaceSessionKey(entry), entry] as const));
}
