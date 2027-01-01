import type { SSHConfigAliasOption } from "@lcode/shared";

export type AliasProxy = Pick<SSHConfigAliasOption, "cloudflareAccess" | "unsupportedProxy">;

// #54 只把标准命令识别为表单选项。程序位置由 Host 独立解析，不传递配置中的路径、参数或凭据。
function isCloudflareAccessCommand(tokens: string[]): boolean {
  const [program, access, ssh, flag, host] = tokens;
  if (!program || access !== "access" || ssh !== "ssh") return false;
  if (!/^(?:(?:[a-z]:[\\/]|\/)(?:.*[\\/])?)?cloudflared(?:\.exe)?$/i.test(program)) return false;
  return (
    (tokens.length === 5 && flag === "--hostname" && host === "%h") ||
    (tokens.length === 4 && flag === "--hostname=%h")
  );
}

// 静态扫描和系统查询使用同一规则。只传递代理种类，none 也占用首条声明的位置。
export function parseAliasProxy(key: string, args: string[]): AliasProxy {
  if (args.length === 1 && args[0]?.toLowerCase() === "none") return {};
  if (key === "proxyjump") return { unsupportedProxy: "ProxyJump" };
  if (isCloudflareAccessCommand(args)) return { cloudflareAccess: true };
  return { unsupportedProxy: "ProxyCommand" };
}
