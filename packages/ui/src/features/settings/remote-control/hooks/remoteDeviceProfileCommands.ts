import {
  createUuid,
  remoteDeviceAuthorityKey,
  remoteDeviceTargetSchema,
  stripRemoteTargetSecrets,
  type RemoteDeviceDefinition,
  type RemoteDeviceMutationRequest,
  type RemoteDeviceMutationResult,
  type RemoteTarget,
} from "@lcode/shared";
import {
  releaseUnusedRemoteCredentials,
  type RemoteCredentialCleanupPorts,
} from "@/features/remote-connection/hooks/remoteCredentialCleanup.js";
import { collectRemoteWorkspaceCredentialKeys } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { isUnchangedReconnect } from "@/features/remote-connection/model/remoteDeviceRoute.js";

export interface RemoteDeviceConnectionIntent {
  deviceId: string;
  profile?: RemoteDeviceDefinition;
  reconnectTarget?: RemoteTarget;
}

interface DevicePorts extends RemoteCredentialCleanupPorts {
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  mutate(request: RemoteDeviceMutationRequest): Promise<RemoteDeviceMutationResult>;
}

async function prepareSave(
  target: RemoteTarget,
  intent: RemoteDeviceConnectionIntent,
  ports: DevicePorts,
): Promise<RemoteDeviceMutationRequest> {
  // 修改地址相当于另一台设备，不能让既有成员随配置修改被重新指向别的主机。
  const previous = intent.profile;
  const sameAuthority =
    !previous ||
    remoteDeviceAuthorityKey(previous.target as RemoteTarget) === remoteDeviceAuthorityKey(target);
  const profile = sameAuthority ? previous : undefined;
  const deviceId = sameAuthority ? intent.deviceId : createUuid();
  const operationId = createUuid();
  const staged: { key: string; value: string }[] = [];
  const credentialKeys: {
    passwordCredentialKey?: string;
    privateKeyPassphraseCredentialKey?: string;
  } = {};
  if (target.kind === "ssh") {
    const old = profile?.target.kind === "ssh" ? profile.target : undefined;
    for (const [field, value] of [
      ["passwordCredentialKey", target.password],
      ["privateKeyPassphraseCredentialKey", target.privateKeyPassphrase],
    ] as const) {
      if (!value) continue;
      // 只改路由时保留原键；切换私钥后即使口令相同也必须隔离两套配置。
      const oldKey = old?.[field];
      if (
        oldKey &&
        (field === "passwordCredentialKey" || old?.privateKeyPath === target.privateKeyPath) &&
        (await ports.load(oldKey)) === value
      ) {
        credentialKeys[field] = oldKey;
        continue;
      }
      const key = `remote-device:${deviceId}:${field}:${operationId}`;
      staged.push({ key, value });
      credentialKeys[field] = key;
    }
  }
  const snapshot = remoteDeviceTargetSchema.parse({
    ...stripRemoteTargetSecrets(target),
    ...credentialKeys,
  });
  const name =
    profile?.name ??
    (target.kind === "ssh"
      ? `${target.username}@${target.host}`
      : target.kind === "wsl"
        ? target.distro || "WSL"
        : target.container);
  try {
    for (const item of staged) await ports.save(item.key, item.value);
  } catch (error) {
    await releaseUnusedRemoteCredentials(
      staged.map((item) => item.key),
      ports,
    );
    throw error;
  }
  return {
    type: "save",
    operationId,
    deviceId,
    expectedRevision: profile?.revision ?? null,
    name: name.slice(0, 200),
    target: snapshot,
  };
}

export function createRemoteDeviceProfileCommands(ports: DevicePorts) {
  const pending = new Map<string, RemoteDeviceMutationRequest>();
  const flights = new Map<string, Promise<RemoteDeviceMutationResult>>();
  const submit = (
    key: string,
    previous: RemoteDeviceDefinition | undefined,
    prepare: () => Promise<RemoteDeviceMutationRequest>,
  ) => {
    const running = flights.get(key);
    if (running) return running;
    const flight = (async () => {
      // 设置响应丢失无法判断提交结果。保留完整脱敏请求，同一操作重试不重新分配或写入凭据。
      const request = pending.get(key) ?? (await prepare());
      pending.set(key, request);
      const result = await ports.mutate(request);
      pending.delete(key);
      const before = collectRemoteWorkspaceCredentialKeys(
        previous?.id === request.deviceId ? [previous] : [],
      );
      const after = collectRemoteWorkspaceCredentialKeys(request.type === "save" ? [request] : []);
      const [candidates, retained] =
        result.status === "applied" ? [before, after] : [after, before];
      await releaseUnusedRemoteCredentials(
        [...candidates].filter((id) => !retained.has(id)),
        ports,
      );
      return result;
    })().finally(() => flights.delete(key));
    flights.set(key, flight);
    return flight;
  };
  const saveConnected = async (
    target: RemoteTarget,
    intent: RemoteDeviceConnectionIntent,
    duplicateMessage?: string,
  ) => {
    const profile = intent.profile;
    // 重连失败后可以返回编辑。只有最终目标和原草稿一致才跳过保存，不能把改过的连接挂到旧设备。
    if (profile && intent.reconnectTarget && isUnchangedReconnect(target, intent.reconnectTarget)) {
      const current = (await ports.getSettings()).remoteDevices?.devices.find(
        (device) => device.id === profile.id,
      );
      if (current?.revision !== profile.revision)
        throw new Error("Remote device changed while connecting; reopen its configuration");
      return current;
    }
    // 尝试索引只保留摘要，不能让临时密码作为 Root 长生命周期 Map 的 key。
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify({ intent, target })),
    );
    const key = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    const result = await submit(key, profile, () => prepareSave(target, intent, ports));
    if (
      result.status === "conflict" &&
      result.device &&
      result.device.id !== intent.deviceId &&
      duplicateMessage
    )
      throw new Error(duplicateMessage);
    if (result.status !== "applied" || !result.device)
      throw new Error(result.reason || "Remote device could not be saved");
    return result.device;
  };
  const removeProfile = async (profile: RemoteDeviceDefinition) => {
    const result = await submit(`remove:${profile.id}:${profile.revision}`, profile, async () => ({
      type: "remove",
      operationId: createUuid(),
      deviceId: profile.id,
      expectedRevision: profile.revision,
    }));
    if (result.status !== "applied") throw new Error(result.reason || "Remote device changed");
  };
  return { saveConnected, removeProfile };
}
