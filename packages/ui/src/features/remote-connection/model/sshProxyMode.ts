import type { SSHConnectOptions } from "@lcode/shared";

export type SshProxySelection =
  | { kind: "direct" }
  | { kind: "cloudflare" }
  | { kind: "default" }
  | { kind: "profile"; profileId: string };

type SshProxyFields = Pick<SSHConnectOptions, "cloudflareAccess" | "useProxy" | "proxyProfileId">;

// 表单、工作区历史和设备重连必须使用同一组互斥字段。别名只在用户选择时回填，
// 恢复时再按当前配置推断会覆盖用户明确选择的直连或设置代理。
export function readSshProxySelection(target: SshProxyFields): SshProxySelection {
  if (target.cloudflareAccess) return { kind: "cloudflare" };
  if (!target.useProxy) return { kind: "direct" };
  return target.proxyProfileId
    ? { kind: "profile", profileId: target.proxyProfileId }
    : { kind: "default" };
}

export function sshProxyFields(selection?: SshProxySelection): SshProxyFields {
  switch (selection?.kind) {
    case "cloudflare":
      return { cloudflareAccess: true };
    case "profile":
      return { useProxy: true, proxyProfileId: selection.profileId };
    case "default":
      return { useProxy: true };
    default:
      return {};
  }
}
