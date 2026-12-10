import type { IntegratedTerminalShellOption, SystemInfo } from "@lcode/shared";
import { ServiceChannels } from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

export interface ISystemService {
  info(): Promise<SystemInfo>;
  /** 无参数探测系统；绝对文件/目录路径只读校验候选，不保存或启动 Shell。 */
  listIntegratedTerminalShells(path?: string): Promise<IntegratedTerminalShellOption[]>;
}

export const ISystemService = createServiceDescriptor<ISystemService>(ServiceChannels.System);
