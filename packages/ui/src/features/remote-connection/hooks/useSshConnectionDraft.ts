import { useCallback, useState } from "react";
import {
  DEFAULT_REMOTE_ASSET_INSTALL_MODE,
  type RemoteAssetInstallMode,
  type RemoteTarget,
  type SSHConfigAliasOption,
} from "@lcode/shared";
import { readSshProxySelection, type SshProxySelection } from "../model/sshProxyMode.js";

export type SSHAuthMethod = "password" | "privateKey";
type SshTarget = Extract<RemoteTarget, { kind: "ssh" }>;
type DestinationField = "host" | "port" | "username";

function initialDraft(
  target?: SshTarget,
  sshProxySelection: SshProxySelection = readSshProxySelection(target ?? {}),
) {
  const sshAuthMethod: SSHAuthMethod = target?.privateKeyPath ? "privateKey" : "password";
  return {
    host: target?.host ?? "",
    port: String(target?.port ?? 22),
    username: target?.username ?? "",
    selectedSshConfigAlias: target?.sshConfigAlias ?? null,
    password: target?.password ?? "",
    privateKeyPath: target?.privateKeyPath ?? "",
    privateKeyPassphrase: target?.privateKeyPassphrase ?? "",
    sshAuthMethod,
    assetInstallMode: target?.assetInstallMode ?? DEFAULT_REMOTE_ASSET_INSTALL_MODE,
    sshProxySelection,
  };
}

function destinationValue(field: DestinationField, raw: string) {
  const value = raw.trim();
  if (field === "host") return value.toLowerCase();
  if (field === "port") return Number(value || "22");
  return value;
}

export function useSshConnectionDraft(supportsCloudflare: boolean) {
  const [draft, setDraft] = useState(() => initialDraft());
  const resetSshDraft = useCallback((target?: SshTarget) => setDraft(initialDraft(target)), []);
  const clearSelectedSshConfigAlias = useCallback(() => {
    setDraft((current) => ({ ...current, selectedSshConfigAlias: null }));
  }, []);
  function update(fields: Partial<typeof draft>) {
    setDraft((current) => ({ ...current, ...fields }));
  }
  function editDestination(field: DestinationField, value: string) {
    // 目标和两种认证方式下的秘密一起更新，避免切换认证方式后把隐藏字段发给新主机。
    setDraft((current) => {
      const changed = destinationValue(field, value) !== destinationValue(field, current[field]);
      return {
        ...current,
        [field]: value,
        ...(changed
          ? { selectedSshConfigAlias: null, password: "", privateKeyPassphrase: "" }
          : {}),
      };
    });
  }
  function setPrivateKeyPath(privateKeyPath: string) {
    setDraft((current) => {
      // 文件选择器异步返回时，用户可能已关掉弹窗或重新编辑。旧选择不能改写新草稿。
      if (current !== draft) return current;
      return {
        ...current,
        privateKeyPath,
        ...(current.privateKeyPath.trim() !== privateKeyPath.trim()
          ? { selectedSshConfigAlias: null, privateKeyPassphrase: "" }
          : {}),
      };
    });
  }
  function applySshConfigAlias(option: SSHConfigAliasOption) {
    // 切换别名按新目标重建，缺失值不能沿用上台设备。手改代理只在再次选中别名时更新。
    const privateKeyPath = option.privateKeyPath?.trim() ?? "";
    setDraft((current) => {
      // 无法还原别名的代理时不可默认直连，编辑主机或切换认证方式也不能解除选择要求。
      let sshProxySelection = current.sshProxySelection;
      if (option.unsupportedProxy) {
        sshProxySelection = { kind: "unselected", directive: option.unsupportedProxy };
      } else if (supportsCloudflare && option.cloudflareAccess) {
        sshProxySelection = { kind: "cloudflare" };
      } else if (
        sshProxySelection.kind === "cloudflare" ||
        sshProxySelection.kind === "unselected"
      ) {
        sshProxySelection = { kind: "direct" };
      }
      return {
        ...current,
        selectedSshConfigAlias: option.alias,
        host: option.host?.trim() || option.alias,
        port: Number.isFinite(option.port) ? String(option.port) : "",
        username: option.username?.trim() ?? "",
        password: "",
        privateKeyPath,
        privateKeyPassphrase: "",
        sshAuthMethod: privateKeyPath ? "privateKey" : "password",
        sshProxySelection,
      };
    });
  }
  return {
    ...draft,
    resetSshDraft,
    clearSelectedSshConfigAlias,
    applySshConfigAlias,
    setHost: (value: string) => editDestination("host", value),
    setPort: (value: string) => editDestination("port", value),
    setUsername: (value: string) => editDestination("username", value),
    setPrivateKeyPath,
    setSshAuthMethod: (sshAuthMethod: SSHAuthMethod) => update({ sshAuthMethod }),
    setSshProxySelection: (sshProxySelection: SshProxySelection) => update({ sshProxySelection }),
    setAssetInstallMode: (assetInstallMode: RemoteAssetInstallMode) => update({ assetInstallMode }),
    setPassword: (password: string) => update({ password }),
    setPrivateKeyPassphrase: (privateKeyPassphrase: string) => update({ privateKeyPassphrase }),
  };
}
