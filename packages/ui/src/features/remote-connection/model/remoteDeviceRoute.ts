import {
  buildSshRouteKey,
  DEFAULT_REMOTE_ASSET_INSTALL_MODE,
  remoteDeviceAuthorityKey,
  type RemoteTarget,
} from "@lcode/shared";

// 同一设备可同时存在旧项目的直连和新项目的隧道。脱敏后的连接仍保留实际路由。
export function matchesDeviceRoute(actual: RemoteTarget | undefined, expected: RemoteTarget) {
  return (
    !!actual &&
    actual.kind === expected.kind &&
    remoteDeviceAuthorityKey(actual) === remoteDeviceAuthorityKey(expected) &&
    (actual.kind !== "ssh" ||
      (expected.kind === "ssh" && buildSshRouteKey(actual) === buildSshRouteKey(expected)))
  );
}

// 只比较可编辑配置。默认端口、默认下载方式和每次连接自动注入的资源包不应触发改档。
export function isUnchangedReconnect(target: RemoteTarget, original: RemoteTarget): boolean {
  if (!matchesDeviceRoute(target, original)) return false;
  if (target.kind !== "ssh" || original.kind !== "ssh") return true;
  return (
    target.sshConfigAlias === original.sshConfigAlias &&
    target.privateKeyPath === original.privateKeyPath &&
    target.password === original.password &&
    target.privateKeyPassphrase === original.privateKeyPassphrase &&
    (target.assetInstallMode ?? DEFAULT_REMOTE_ASSET_INSTALL_MODE) ===
      (original.assetInstallMode ?? DEFAULT_REMOTE_ASSET_INSTALL_MODE)
  );
}
