// runtime 内部实现与注入点的类型面。内部模块：不进 package.json exports。
import type { ComputerUseRuntime, ComputerUseRuntimeOptions } from "../../index.js";
import type { callBrokerMethod } from "./broker.js";
import type { NativeCuaHelperV2Client } from "./native-helper-v2.js";

export interface BrokerComputerUseRuntimeOptions extends ComputerUseRuntimeOptions {
  /** 仅供包内测试注入；公开 createComputerUseRuntime 不暴露第二条 transport 写入路径。 */
  callBrokerMethod?: typeof callBrokerMethod;
  /** 仅供包内测试注入原生瞬借指针客户端，不改变公开入口边界。 */
  nativeV2Client?: NativeCuaHelperV2Client;
}

/** 产品 runtime：把 14 方法转发到 Helper broker，本进程不加载原生驱动。 */
export declare function createBrokerComputerUseRuntime(
  options?: BrokerComputerUseRuntimeOptions,
): ComputerUseRuntime;

/** 占位失败形状的唯一定义点（UNAVAILABLE_TEXT 的所有者）。 */
export declare const UNAVAILABLE_TEXT: string;
