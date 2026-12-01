import type { BootstrapModule } from "./cli-types.js";

type ProtocolEntrypointModule = typeof import("@lcode/bootstrap/protocol-entrypoint");

let bootstrapModulePromise: Promise<BootstrapModule> | undefined;
let protocolEntrypointModulePromise: Promise<ProtocolEntrypointModule> | undefined;

export const loadBootstrapModule = (): Promise<BootstrapModule> => {
  bootstrapModulePromise ??= import("@lcode/bootstrap");
  return bootstrapModulePromise;
};

/**
 * 协议服务专用轻量入口：避免 `app-server` 冷启时通过 `@lcode/bootstrap` 根导出
 * 提前求值 TUI、Prompt、CLI 子命令及完整 `createLCodeApp` 模块图。
 */
export const loadProtocolEntrypointModule = (): Promise<ProtocolEntrypointModule> => {
  protocolEntrypointModulePromise ??= import("@lcode/bootstrap/protocol-entrypoint");
  return protocolEntrypointModulePromise;
};
