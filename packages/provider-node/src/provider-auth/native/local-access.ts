import type { LocalIO } from "./local-io.js";

// 不让单个不可读的候选遮蔽可用的后备来源。只有所有来源均未命中才报告权限问题。
export function observeLocalAccess(io: LocalIO) {
  let denied = false;
  async function observe<T>(operation: Promise<T>, command = ""): Promise<T> {
    try {
      return await operation;
    } catch (error) {
      const { code, stderr } = (error ?? {}) as { code?: unknown; stderr?: unknown };
      const locked = io.platform === "darwin" && command === "security" && code === 36;
      const deniedBySecretService =
        io.platform === "linux" &&
        command === "secret-tool" &&
        typeof stderr === "string" &&
        /org\.freedesktop\.(?:Secret\.Error\.IsLocked|DBus\.Error\.AccessDenied)\b/u.test(stderr);
      if (code === "EACCES" || code === "EPERM" || locked || deniedBySecretService) denied = true;
      throw error;
    }
  }
  return {
    denied: () => denied,
    io: {
      ...io,
      read: (path) => observe(io.read(path)),
      run: (command, ...args) => observe(io.run(command, ...args), command),
    } satisfies LocalIO,
  };
}
