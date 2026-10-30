/**
 * Host 反向请求的截止时间。
 * 链路丢包时必须让当前命令失败，而不是让命令与 Host watchdog 互相等待：
 * CLI 不允许无限期等待 Host 响应（见 specs/protocol-request-liveness-and-recovery.md）。
 */

/** 元数据读取（绑定、能力、会话引用、执行集解析）；Host 正常在毫秒级返回。 */
export const PROTOCOL_METADATA_REQUEST_TIMEOUT_MS = 30_000;

/** 工作树准备包含检出、环境准备与 setup；依赖安装上限 600 秒，这里留出检出余量。 */
export const PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS = 15 * 60_000;
