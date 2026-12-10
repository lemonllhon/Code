import type { BackendPlatform } from "./backendPlatform.js";

// 格式展开触发物理行数上限；类型单独维护，原适配器继续重导出相同接口。
export interface ToolBackendOptions {
  /** HostDataRoot 下 runtime-environments 数据目录（tool-backends/tool-store 同级）。 */
  dataDir: string;
  /** 构建期随应用提供的绝对 mise 可执行文件路径。 */
  backendPath?: string;
  /** Host 注入的受控网络 transport；仅用于工具安装与范围版本查询。 */
  fetch?: typeof globalThis.fetch;
  /** Host 注入的受控网络环境；只用于 mise 子进程，不能由 fetch 替代。 */
  resolveEnv?: () => Promise<NodeJS.ProcessEnv>;
  /** 测试/打包校验使用的平台覆盖；生产默认读取当前 Node 平台。 */
  platform?: BackendPlatform;
  fetchTimeoutMs?: number;
}

export interface ToolVersionResolutionParams {
  key: string;
  constraint: string;
  signal?: AbortSignal;
}

export interface ToolInstallParams {
  key: string;
  version: string;
  /** pnpm 必须使用同一冻结计划已安装的受管 Node，不借宿主 Node。 */
  nodePath?: string;
  signal?: AbortSignal;
}
