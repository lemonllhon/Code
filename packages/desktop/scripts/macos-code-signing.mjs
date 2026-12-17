import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const runCodesign = (command, args) => execFileAsync(command, args, { timeout: 120_000 });

/** 主应用签名策略只有这一处解析；关闭证书模式仍需重新 ad-hoc 封印，不等于跳过签名。 */
export function resolveMacAppSigningPolicy(env = process.env) {
  if (env.LCODE_ENABLE_MAC_SIGN !== "1") {
    return { identity: "-", hardenedRuntime: false, requireAdhoc: true };
  }
  const rawIdentity =
    env.LCODE_CODESIGN_IDENTITY?.trim() ||
    env.APPLE_SIGNING_IDENTITY?.trim() ||
    env.CSC_NAME?.trim();
  const identity = rawIdentity?.replace(/^Developer ID Application:\s*/, "").trim();
  if (!identity || identity === "-")
    throw new Error("macOS certificate signing requires a signing identity");
  return {
    identity,
    hardenedRuntime: true,
    requireAdhoc: false,
  };
}

/** 只封印本机可执行文件；默认 ad-hoc（--timestamp=none），证书模式显式传入 secureTimestamp 时附带 --timestamp 以满足公证。 */
export async function signMacExecutable(
  executablePath,
  { identity = "-", hardenedRuntime = false, secureTimestamp = false, run = runCodesign } = {},
) {
  const resolvedIdentity = identity?.trim() || "-";
  const useSecureTimestamp = Boolean(secureTimestamp && resolvedIdentity !== "-");
  await run("/usr/bin/codesign", [
    "--force",
    "--sign",
    resolvedIdentity,
    useSecureTimestamp ? "--timestamp" : "--timestamp=none",
    ...(hardenedRuntime ? ["--options", "runtime"] : []),
    executablePath,
  ]);
  await run("/usr/bin/codesign", ["--verify", "--strict", executablePath]);
}
