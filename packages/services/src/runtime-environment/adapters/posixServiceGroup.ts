import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const QUERY_TIMEOUT_MS = 1_000;
const MAX_PROCESS_TABLE_BYTES = 4 * 1024 * 1024;

export type PosixServiceGroupObservation = { kind: "empty" | "active" | "unavailable" };

/** 仅确认退出，不从查询结果认领或终止进程；失败的 ps 不能当作空组。 */
export async function observePosixServiceGroup(
  groupId: number,
  options: { query?: () => Promise<string>; observerPid?: number } = {},
): Promise<PosixServiceGroupObservation> {
  if (!Number.isInteger(groupId) || groupId <= 1) return { kind: "unavailable" };
  try {
    const stdout = options.query
      ? await options.query()
      : (
          await exec("ps", ["-ax", "-o", "pid=,pgid=,stat="], {
            encoding: "utf8",
            timeout: QUERY_TIMEOUT_MS,
            maxBuffer: MAX_PROCESS_TABLE_BYTES,
            env: { ...process.env, LC_ALL: "C" },
            windowsHide: true,
          })
        ).stdout;
    let observedSelf = false;
    let active = false;
    for (const line of stdout.trim().split(/\r?\n/u)) {
      const fields = line.trim().split(/\s+/u);
      const pid = Number(fields[0]);
      const group = Number(fields[1]);
      const state = fields[2];
      if (fields.length !== 3 || !Number.isInteger(pid) || pid < 0 || !state)
        return { kind: "unavailable" };
      // 系统 PID 0 不能影响用户进程组的退出证明。
      if (pid === 0) continue;
      if (!Number.isInteger(group) || group < 0) return { kind: "unavailable" };
      if (pid === (options.observerPid ?? process.pid) && !state.startsWith("Z"))
        observedSelf = true;
      if (group === groupId && !state.startsWith("Z")) active = true;
    }
    return { kind: observedSelf ? (active ? "active" : "empty") : "unavailable" };
  } catch {
    return { kind: "unavailable" };
  }
}
