import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseHelperArguments } from "./src/helper/helper-args.js";
import { createHelperBackend, projectProducerResult } from "./src/helper/helper-backend.js";
import { createHelperBrokerServer } from "./src/helper/helper-broker-server.js";
import { waitForHelperCredentialBootstrap } from "./src/helper/helper-credential-bootstrap.js";
import {
  readHelperPermissionStatus,
  runHelperPermissionMode,
} from "./src/helper/helper-permissions.js";
import { runHelperProcess, sendHelperControl } from "./src/helper/helper-runtime.js";

export {
  createHelperBackend,
  createHelperBrokerServer,
  parseHelperArguments,
  projectProducerResult,
  readHelperPermissionStatus,
  runHelperPermissionMode,
  runHelperProcess,
  waitForHelperCredentialBootstrap,
};

function isDirectEntrypoint() {
  const entry = process.argv[1];
  if (typeof entry !== "string") return false;
  // 修复：macOS 上 /var -> /private/var 等符号链接会导致 resolve(entry) 与 import.meta.url 不一致，
  // 统一 realpath 归一化避免直接启动时静默退出。
  let resolvedEntry;
  try {
    resolvedEntry = realpathSync(resolve(entry));
  } catch {
    resolvedEntry = resolve(entry);
  }
  return import.meta.url === pathToFileURL(resolvedEntry).href;
}

if (isDirectEntrypoint()) {
  runHelperProcess().catch((error) => {
    // 启动失败时 Broker 尚未就绪。父进程只消费固定错误码，详细错误消息不应下发界面。
    const reasonCode = error?.details?.reasonCode;
    sendHelperControl("error", {
      message: error instanceof Error ? error.message : "Computer Use Helper startup failed.",
      ...(reasonCode ? { reasonCode } : {}),
    });
    process.exitCode = 1;
  });
}
