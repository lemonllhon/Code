import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { POSIX_SERVICE_GUARDIAN_SOURCE } from "./posixServiceGuardianSource.js";
import {
  observePosixServiceGroup,
  type PosixServiceGroupObservation,
} from "./posixServiceGroup.js";

export interface PosixServiceGuardian {
  child: ChildProcess;
  stop(): void;
  confirmStopped(): Promise<boolean>;
}

/**
 * 根因：POSIX detached 不会随 Host 死亡回收。常驻组长通过私有父管道 EOF 回收所属组，
 * Host 仍须在 close 后核验整组退出，不把启动器自身的 exit 当业务停止证明。
 */
export function spawnPosixServiceGuardian(
  params: {
    argv: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    onRootExit(): void;
  },
  io: {
    spawn?: typeof spawn;
    observe?: (groupId: number) => Promise<PosixServiceGroupObservation>;
  } = {},
): PosixServiceGuardian {
  const nonce = randomUUID();
  const child = (io.spawn ?? spawn)(
    process.execPath,
    ["--input-type=commonjs", "-e", POSIX_SERVICE_GUARDIAN_SOURCE, nonce],
    {
      cwd: params.cwd,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      detached: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const closed = Promise.withResolvers<void>();
  let rootExited = false;
  child.once("close", () => closed.resolve());
  child.on("message", (message) => {
    if (
      !rootExited &&
      message &&
      typeof message === "object" &&
      "kind" in message &&
      "nonce" in message &&
      Object.keys(message).length === 2 &&
      message.kind === "root-exit" &&
      message.nonce === nonce
    ) {
      rootExited = true;
      params.onRootExit();
    }
  });
  const send = (message: object) => {
    if (!child.connected) return;
    child.send(message, (error) => {
      // 断开也会触发守护回收；发送失败从不生成退出证明。
      if (error && child.connected) child.disconnect();
    });
  };
  send({ kind: "start", nonce, argv: params.argv, cwd: params.cwd, env: params.env });
  return {
    child,
    stop: () => send({ kind: "stop", nonce }),
    async confirmStopped() {
      await closed.promise;
      if (!child.pid) return true;
      return (await (io.observe ?? observePosixServiceGroup)(child.pid)).kind === "empty";
    },
  };
}
