import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readAuthorizationDependency } from "@lcode/provider-node";
import {
  watchFileInvalidation,
  withFileLock,
  withProviderMutationBarrier,
} from "@lcode/shared/node";
import type { ICredentialService } from "#src/domains/providers/credential/credential.js";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { storeSchema, type StoredAccount } from "./providerAccountStoreSchema.js";

const STORE_KEY = "model-provider-oauth-accounts-v1";
const HOST_KEY = "model-provider-oauth-host-id-v1";

export type PublicStoredAccount = Omit<StoredAccount, "grant" | "generation" | "restoreEpoch">;

export interface PublicStoredAccountsSnapshot {
  readonly accounts: readonly PublicStoredAccount[];
  /** 仅在底层启用了 watchFile stat 签名校验且文档稳定时提供，供上层投影缓存建键。 */
  readonly cacheKey?: string;
}

export class ProviderAccountStorage {
  readonly #backupRestoreMarkerPath: string;
  #localWriteGeneration = 0;
  #publicCache?: {
    readonly signature: string;
    readonly accounts: readonly PublicStoredAccount[];
    readonly cacheKey: string;
  };

  constructor(
    private readonly credentials: ICredentialService,
    private readonly lockPath: string,
    private readonly watchFile?: string,
  ) {
    this.#backupRestoreMarkerPath = join(
      dirname(resolve(this.lockPath)),
      "provider-backup-restore.json",
    );
  }

  async read(): Promise<StoredAccount[]> {
    // 旧 HTTP 渠道已移除：保留原加密记录，但所有运行时读取均不可再刷新或派发它。
    return (await this.readForBackupTransaction()).filter(
      (account) => account.channelId !== "antigravity",
    );
  }

  async readForBackupTransaction(): Promise<StoredAccount[]> {
    return withProviderMutationBarrier(this.lockPath, async () => {
      const raw = await this.credentials.load(STORE_KEY);
      return raw ? storeSchema.parse(JSON.parse(raw)).accounts : [];
    });
  }

  async hostId(): Promise<string> {
    return withFileLock(this.lockPath, async () => {
      const stored = await this.credentials.load(HOST_KEY);
      if (stored && /^urn:uuid:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(stored))
        return stored;
      // 上游把机器标识作为API授权身份的一部分，不能在每次登录时重新随机生成。
      const id = `urn:uuid:${randomUUID()}`;
      await this.credentials.save(HOST_KEY, id);
      return id;
    });
  }

  async mutate(update: (accounts: StoredAccount[]) => void): Promise<string> {
    this.#publicCache = undefined;
    try {
      return await withProviderMutationBarrier(this.lockPath, () => this.#mutateLocked(update));
    } finally {
      this.#localWriteGeneration += 1;
      this.#publicCache = undefined;
    }
  }

  async #mutateLocked(update: (accounts: StoredAccount[]) => void): Promise<string> {
    return withFileLock(this.lockPath, async () => {
      // 普通账号修改及备份回滚仍读取完整原记录，不能因运行时过滤而擦除历史凭据。
      const accounts = await this.readForBackupTransaction();
      update(accounts);
      const serialized = JSON.stringify({ version: 1, accounts });
      await this.credentials.save(STORE_KEY, serialized);
      // 返回与 readPublic() 同源的公开签名，供本地写入方抑制同一文件的 fs.watch 自我回弹。
      return JSON.stringify(
        this.#toPublicAccounts(storeSchema.parse(JSON.parse(serialized)).accounts),
      );
    });
  }

  #toPublicAccounts(accounts: readonly StoredAccount[]): PublicStoredAccount[] {
    return accounts
      .filter((account) => account.channelId !== "antigravity")
      .map(
        ({ grant: _grant, generation: _generation, restoreEpoch: _epoch, ...account }) => account,
      );
  }

  async readPublic(): Promise<PublicStoredAccount[]> {
    return this.#toPublicAccounts(await this.read());
  }

  /**
   * 带双文件 stat 签名校验的公开账号快照读取。
   *
   * 根因：Host 每次冷订阅调用 `ensureAccountProviderConfigSynced` 时都会触发 `readPublic()`，
   * 反复加 OS 锁、解密 `credentials.json` 并跑全量 Zod 校验（占复用订阅 ~12ms）。
   * 修复依据：在配置了 `watchFile` 时先检查 `(watchFile, provider-backup-restore.json)` 的 stat；
   * 若存在未完成恢复标记立即清缓存并回落完整 `withProviderMutationBarrier` 读盘（保留 fail-closed），
   * 若签名与本地写入代次均未变化则直接返回缓存快照与稳定 `cacheKey`。
   */
  async readPublicSnapshot(): Promise<PublicStoredAccountsSnapshot> {
    if (!this.watchFile) {
      return { accounts: await this.readPublic() };
    }
    const generation = this.#localWriteGeneration;
    const before = await this.#statWatchAndRestoreMarker();
    if (before.restoreMarkerPresent) {
      this.#publicCache = undefined;
      return { accounts: await this.readPublic() };
    }
    if (this.#publicCache && this.#publicCache.signature === before.signature) {
      return {
        accounts: this.#publicCache.accounts,
        cacheKey: this.#publicCache.cacheKey,
      };
    }
    const accounts = await this.readPublic();
    const after = await this.#statWatchAndRestoreMarker();
    if (
      !after.restoreMarkerPresent &&
      before.signature === after.signature &&
      generation === this.#localWriteGeneration
    ) {
      const cacheKey = `${generation}:${after.signature}`;
      this.#publicCache = { signature: after.signature, accounts, cacheKey };
      return { accounts, cacheKey };
    }
    return { accounts };
  }

  async #statWatchAndRestoreMarker(): Promise<{
    readonly restoreMarkerPresent: boolean;
    readonly signature: string;
  }> {
    const [watchSig, restoreSig] = await Promise.all([
      statSignature(this.watchFile!),
      statSignature(this.#backupRestoreMarkerPath),
    ]);
    return {
      restoreMarkerPresent: restoreSig !== "missing",
      signature: `${this.#localWriteGeneration}|${watchSig}|${restoreSig}`,
    };
  }
}

async function statSignature(filePath: string): Promise<string> {
  try {
    const value = await stat(filePath, { bigint: true });
    return [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs].join(":");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
}

/** 原子凭据文件替换发生在其他window-scoped Host时，也要通知当前Registry重读。 */
export function watchProviderAccountStorage(
  file: string | undefined,
  onChange: (signal: AbortSignal) => Promise<void>,
): { ready: Promise<void>; dispose: () => void } {
  if (!file) return { ready: Promise.resolve(), dispose: () => {} };
  return watchFileInvalidation({
    filePath: file,
    onInvalidate: onChange,
    onError: (_error, phase) =>
      createServiceLogger("provider-accounts").warn(
        undefined,
        phase === "watch"
          ? "Account change observation failed; reload settings to refresh"
          : "Account change refresh failed; observation remains active",
      ),
  });
}

export function authorizationFailureMessage(error: unknown): string {
  return readAuthorizationDependency(error) ?? "OAUTH_AUTHORIZATION_FAILED";
}
