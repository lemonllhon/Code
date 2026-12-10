import type { ExecutionEnvOverlay, ExecutionResult } from "./execution.port.js";

interface EmbeddedSearchCommandBackend {
  command: string;
  args?: string[];
  /** 桌面端 Electron Helper 执行 lcode.cjs 时必须带 ELECTRON_RUN_AS_NODE=1。 */
  env?: Record<string, string>;
}

export interface EmbeddedSearchInternalCliBackend extends EmbeddedSearchCommandBackend {
  kind: "internal-cli";
}

export interface EmbeddedSearchArgv0DispatchBackend extends EmbeddedSearchCommandBackend {
  kind: "argv0-dispatch";
}

export interface EmbeddedSearchNativeBinariesBackend {
  kind: "native-binaries";
  findCommand: string;
  grepCommand: string;
  rgCommand: string;
}

export type EmbeddedSearchBackend =
  | EmbeddedSearchInternalCliBackend
  | EmbeddedSearchArgv0DispatchBackend
  | EmbeddedSearchNativeBinariesBackend;

export interface ExecutionEmbeddedSearchPrelude {
  kind: "embedded-search";
  backend: EmbeddedSearchBackend;
  /** false 时不定义 find/grep，只保留与原契约一致的 rg fallback。 */
  findAndGrepEnabled?: boolean;
}

export interface ExecutionBatchJobSpec {
  id: string;
  command: string;
  cwd?: string;
  after?: string[];
  timeoutMs?: number;
}

export interface ExecutionBatchRequest {
  jobs: ExecutionBatchJobSpec[];
  cwd?: string;
  workspaceRoot?: string;
  env?: ExecutionEnvOverlay;
  defaultTimeoutMs?: number;
  maxTotalInlineBytes?: number;
  failFast?: boolean;
  shellProgram?: string;
  shellDialect?: string;
}

export interface ExecutionBatchJobOutcome {
  id: string;
  command: string;
  skipped: boolean;
  result?: ExecutionResult;
}

export interface ExecutionBatchResult {
  durationMs: number;
  results: ExecutionBatchJobOutcome[];
}

export interface ExecutionOutlineSymbol {
  kind: string;
  name: string;
  signature: string;
  startLine: number;
  endLine: number;
}

export interface ExecutionOutlineRequest {
  path: string;
  workspaceRoot?: string;
  maxSymbols?: number;
}

export interface ExecutionOutlineResult {
  language: string;
  totalLines: number;
  symbols: ExecutionOutlineSymbol[];
  durationMs: number;
}

/**
 * 冻结的项目执行上下文（spec: specs/worktree-runtime-environments.md §9.2）。
 * 一命令一份不可变值；resourceLeaseToken 仅内部传递，不得进入投影或日志。
 */
export interface ProjectExecutionContext {
  environmentId: string;
  revision: number;
  manifestDigest: string;
  executionScope: { workspacePath: string; workspaceIdentity?: string };
  cwd: string;
  toolPaths: Readonly<Record<string, string>>;
  envOverlay: ExecutionEnvOverlay;
  resourceLeaseToken: string;
}

/**
 * 环境解析 port（spec §9.3）：每次真实 spawn 前按绑定解析冻结上下文。
 * 经 contracts 公共出口注入；不得引用运行环境服务实现。
 */
export interface ProjectEnvironmentResolverPort {
  resolveContext(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    environmentId: string;
    /** 消费者标识（session/terminal/mcp/service/candidate），用于引用结算与诊断。 */
    consumer: string;
  }): Promise<ProjectExecutionContext>;
}
