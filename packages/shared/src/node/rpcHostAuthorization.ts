import { createHash, timingSafeEqual } from "node:crypto";

export const RPC_HOST_PROOF_HEADER = "x-lcode-host-proof";

export function takeRpcHostSecret(env: NodeJS.ProcessEnv): string | undefined {
  const secret = env.LCODE_RPC_HOST_SECRET;
  // 仅监听进程持有签发凭据，随后启动的终端和 Agent 不应继承。
  delete env.LCODE_RPC_HOST_SECRET;
  return secret;
}

export function isRpcLoopbackHost(host: string): boolean {
  return ["127.0.0.1", "::1", "localhost"].includes(host.trim().toLowerCase());
}

export function allowsLocalRpcRequest(url: string, origin?: string): boolean {
  const local = (value: string): boolean => {
    const parsed = URL.parse(value);
    return (
      !!parsed &&
      ["http:", "https:"].includes(parsed.protocol) &&
      (parsed.hostname === "[::1]" || isRpcLoopbackHost(parsed.hostname))
    );
  };
  return local(url) && (origin === undefined || local(origin));
}

export function createRpcHostProofVerifier(secret?: string, webToken?: string) {
  // 普通登录不能签发 Host 权限，未配置独立凭据时只提供普通连接。
  const value = secret?.trim();
  const digest = (input: string) => createHash("sha256").update(input).digest();
  const expected =
    value && Buffer.byteLength(value) >= 32 && value !== webToken?.trim()
      ? digest(value)
      : undefined;
  return (proof?: string): boolean =>
    Boolean(expected && proof && timingSafeEqual(expected, digest(proof)));
}
