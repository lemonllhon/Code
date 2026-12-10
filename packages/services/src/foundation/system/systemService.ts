import { homedir } from "node:os";
import type { IntegratedTerminalShellOption, SystemInfo } from "@lcode/shared";
import type { ISystemService } from "./system.js";
import { listIntegratedTerminalShellOptions } from "./integratedTerminalShells.js";

interface CreateSystemServiceOptions {
  env?: NodeJS.ProcessEnv;
  isExecutable?: (path: string) => boolean;
  platform?: NodeJS.Platform;
}

export function createSystemService(options: CreateSystemServiceOptions = {}): ISystemService {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  return {
    async info(): Promise<SystemInfo> {
      return { homedir: homedir(), platform: process.platform };
    },

    async listIntegratedTerminalShells(path?: string): Promise<IntegratedTerminalShellOption[]> {
      return listIntegratedTerminalShellOptions({
        env,
        isExecutable: options.isExecutable,
        platform,
        path,
      });
    },
  };
}
