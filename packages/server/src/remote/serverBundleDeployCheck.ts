import type { IRemoteBackend } from "@lcode/server/remote/backend.js";
import { quotePosixPathArg, quotePosixShellArg } from "@lcode/server/remote/posixShell.js";
import { PROJECT_NATIVE_SERVER_MARKERS } from "./remoteBundleCapabilityCheck.js";

export const REQUIRED_SERVER_BUNDLE_MARKERS: readonly string[] = [
  "--remote-host-stdio",
  "remoteTaskContinuation",
  "skill-sync",
  "mcp-sync",
  "plugin-sync",
  "__lcode_rpc_nested_uint8array_v1",
  "exportMarketplaceSourceArchive",
  "importMarketplaceSourceArchive",
  // 修复依据：开发态远端同版本旧包若缺少工作树执行或协作工作集通道，必须触发自动重部署。
  "worktree/prepareExecution",
  "projectExecutionSet",
  ...PROJECT_NATIVE_SERVER_MARKERS,
];

export type ServerBundleDeployDecision =
  | { shouldDeploy: false }
  | { shouldDeploy: true; reason: string };

export async function checkServerBundleRequiredMarkers(
  backend: IRemoteBackend,
  nodePath: string,
  serverPath: string,
): Promise<ServerBundleDeployDecision> {
  const script = `
const fs = require("fs");
const content = fs.readFileSync(process.argv[1], "utf8");
const missing = ${JSON.stringify(REQUIRED_SERVER_BUNDLE_MARKERS)}.filter((marker) => !content.includes(marker));
if (missing.length > 0) {
  console.error("missing required server bundle markers: " + missing.join(","));
  process.exit(2);
}
`;
  const stream = await backend.exec(
    `${quotePosixPathArg(nodePath)} -e ${quotePosixShellArg(script)} ${quotePosixPathArg(serverPath)}`,
  );
  return new Promise((resolve, reject) => {
    let stderrText = "";
    stream.stderr.on("data", (chunk: Buffer | string) => {
      if (stderrText.length >= 2048) {
        return;
      }
      stderrText += chunk.toString();
    });
    stream.onClose((code) => {
      if (code === 0) {
        resolve({ shouldDeploy: false });
        return;
      }
      // 未收到有效退出状态只能说明探测中断，不能据此认定同版本 bundle 缺少接口。
      if (!Number.isInteger(code) || code < 0) {
        reject(new Error(`remote server marker check interrupted (code ${code})`));
        return;
      }
      const detail = stderrText.trim() || `remote deploy check exited with code ${code}`;
      resolve({
        shouldDeploy: true,
        reason: `remote server bundle missing required markers: ${detail}`,
      });
    });
  });
}
