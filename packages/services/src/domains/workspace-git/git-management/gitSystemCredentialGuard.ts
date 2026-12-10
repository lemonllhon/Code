import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  GitCredentialResult,
  GitCredentialRequest,
  GitAuthenticationReference,
} from "@lcode/shared";
import type { GitCommandProvider } from "#src/domains/workspace-git/git/providers/gitCommandProvider.js";
import { readSystemGitCredential } from "./gitSystemCredential.js";

export const systemGitCredentialAttemptSchema = z
  .object({
    server: z.string().url(),
    username: z.string().max(512),
    confirmedUsername: z.string().max(512).optional(),
    id: z.string().uuid(),
    status: z.enum(["pending", "rejected"]).optional(),
    owner: z
      .object({ pid: z.number().int().positive(), id: z.string().uuid() })
      .strict()
      .optional(),
  })
  .strict();
export type SystemGitCredentialAttempt = z.infer<typeof systemGitCredentialAttemptSchema>;
export type GitCredentialLifecycle = Pick<GitCredentialRequest, "operation" | "attemptId"> & {
  authentication?: Pick<GitAuthenticationReference, "id"> &
    Partial<Pick<GitAuthenticationReference, "revision">>;
};
type State = { systemCredentialAttempts: SystemGitCredentialAttempt[] };
const activeOwners = new Set<string>();
const processAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};
const target = (value: string, username?: string) => {
  const url = new URL(value);
  return {
    server: url.origin,
    username: (username ?? decodeURIComponent(url.username)).toLowerCase(),
  };
};

/** 仅由明确账号保存/重选调用；原 profile 的 CAS 写入同时提交恢复意图。 */
export function resetSystemGitCredentialAttempts(state: State, value: string, username: string) {
  const key = target(value, username);
  for (let i = state.systemCredentialAttempts.length - 1; i >= 0; i--) {
    const attempt = state.systemCredentialAttempts[i]!;
    if (attempt.server === key.server && (!attempt.username || attempt.username === key.username))
      state.systemCredentialAttempts.splice(i, 1);
  }
}

export function createSystemGitCredentialGuard(options: {
  change<T>(edit: (state: State) => T): Promise<T>;
}) {
  const owner = { pid: process.pid, id: randomUUID() };
  activeOwners.add(owner.id);
  const settle = async (
    value: string,
    username: string,
    id: string,
    outcome: "approve" | "reject" | "release",
  ): Promise<GitCredentialResult> => {
    if (!id || !["http:", "https:"].includes(new URL(value).protocol))
      throw new Error("git-account-invalid-approval");
    const key = target(value, username);
    await options.change((state) => {
      const index = state.systemCredentialAttempts.findIndex(
        (a) =>
          a.id === id &&
          a.server === key.server &&
          (a.confirmedUsername ?? a.username) === key.username,
      );
      const attempt = state.systemCredentialAttempts[index];
      // 中文依据：只有 Git erase 证明认证拒绝；网络结束只能结算原 pending，迟到成功也不能撤销拒绝。
      if (!attempt || attempt.status === "rejected") return;
      if (outcome === "reject") attempt.status = "rejected";
      else state.systemCredentialAttempts.splice(index, 1);
    });
    return { kind: "ack" };
  };
  return {
    dispose: () => {
      activeOwners.delete(owner.id);
    },
    settle,
    async read(
      command: GitCommandProvider,
      cwd: string,
      value: string,
      username?: string,
    ): Promise<GitCredentialResult> {
      if (!activeOwners.has(owner.id)) throw new Error("git-account-scope-unavailable");
      const requestedUsername =
        username ?? (decodeURIComponent(new URL(value).username) || undefined);
      const key = target(value, requestedUsername),
        id = randomUUID();
      await options.change((state) => {
        // 中文依据：旧记录只证明曾读取，不能证明坏密码；清理未知结果与已退出 owner，保留明确拒绝及活跃尝试。
        state.systemCredentialAttempts = state.systemCredentialAttempts.filter(
          (attempt) =>
            attempt.status === "rejected" ||
            (attempt.status === "pending" &&
              attempt.owner &&
              (attempt.owner.pid === process.pid
                ? activeOwners.has(attempt.owner.id)
                : processAlive(attempt.owner.pid))),
        );
        const matching = state.systemCredentialAttempts.filter(
          (a) =>
            a.server === key.server &&
            (!a.username || !key.username || a.username === key.username),
        );
        // 中文依据：活跃占用不能证明凭证失效；只有明确 reject 才提示修复凭证，且拒绝优先于占用。
        if (matching.some((a) => a.status === "rejected"))
          throw new Error("git-account-system-credential-blocked");
        if (matching.length) throw new Error("git-account-system-credential-busy");
        state.systemCredentialAttempts.push({ ...key, id, status: "pending", owner });
      });
      try {
        const credential = await readSystemGitCredential(command, cwd, value, requestedUsername);
        if (credential.kind !== "http") throw new Error("git-account-credential-unavailable");
        await options.change((state) => {
          const attempt = state.systemCredentialAttempts.find((a) => a.id === id);
          if (!attempt || !activeOwners.has(owner.id))
            throw new Error("git-account-scope-unavailable");
          attempt.confirmedUsername = credential.username.toLowerCase();
        });
        return { ...credential, attemptId: id };
      } catch (error) {
        await settle(value, requestedUsername ?? "", id, "release").catch(() => {});
        throw error;
      }
    },
    async approve(value: string, username: string, id: string): Promise<GitCredentialResult> {
      return settle(value, username, id, "approve");
    },
  };
}
