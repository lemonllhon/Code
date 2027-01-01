import type { SSHConfigAliasOption, SSHConnectOptions } from "@lcode/shared";

type ResolvedSshProxySelection =
  | { kind: "direct" }
  | { kind: "cloudflare" }
  | { kind: "default" }
  | { kind: "profile"; profileId: string };

// 未支持的别名路由只存在于草稿中。必须由用户明确选择后才能转换为连接参数。
export type SshProxySelection =
  | ResolvedSshProxySelection
  | { kind: "unselected"; directive: NonNullable<SSHConfigAliasOption["unsupportedProxy"]> };

type SshProxyFields = Pick<SSHConnectOptions, "cloudflareAccess" | "useProxy" | "proxyProfileId">;

// 表单、工作区历史和设备重连必须使用同一组互斥字段。别名只在用户选择时回填，
// 恢复时再按当前配置推断会覆盖用户明确选择的直连或设置代理。
export function readSshProxySelection(target: SshProxyFields): ResolvedSshProxySelection {
  if (target.cloudflareAccess) return { kind: "cloudflare" };
  if (!target.useProxy) return { kind: "direct" };
  return target.proxyProfileId
    ? { kind: "profile", profileId: target.proxyProfileId }
    : { kind: "default" };
}

export function sshProxyFields(selection?: ResolvedSshProxySelection): SshProxyFields {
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
