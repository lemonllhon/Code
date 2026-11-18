export function agyPlatform(os?: string, arch?: string, musl?: boolean): string | null;
export function managedAgyPath(env?: NodeJS.ProcessEnv, home?: string, os?: string): string;
export function ensureManagedAgy(options?: {
  bin?: string;
  platform?: string | null;
  signal?: AbortSignal;
}): Promise<string>;
/** 仅限父 transport 确认对应 Worker 退出后清理。 */
export function releaseManagedAgyLocks(options: {
  bin?: string;
  pid?: number;
  threadId: number;
}): Promise<void>;
