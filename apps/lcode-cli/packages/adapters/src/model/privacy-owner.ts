import { createHash } from "node:crypto";
import type { SessionStorePort } from "@lcode/contracts";
import type { EffectiveProviderExecutionPolicy } from "@lcode/shared";
import { PrivacyEngine, type PrivacyEngineState } from "./privacy-engine.js";

export interface PrivacyCipher {
  encrypt(text: string): string;
  decrypt(text: string): string;
}
export interface PrivacyExecutionScope {
  lifetime?: "request";
  requestId?: string;
  sessionId: string;
  workspaceIdentity: string;
  remoteSessionId?: string;
  branchGeneration?: number;
}
const TYPE = "runtime/model_privacy";

/** 每个执行 App 一个 owner；各会话/分支/供应商/规则版本在原 Store 中独立加密。 */
export class ModelPrivacyOwner {
  private states = new Map<string, Promise<PrivacyEngine>>();
  private writes = new Map<string, Promise<void>>();
  constructor(
    private store: Pick<SessionStorePort, "sessionEntries" | "saveSessionEntry">,
    private cipher: () => Promise<PrivacyCipher>,
  ) {}
  scopeKey(
    scope: PrivacyExecutionScope,
    providerId: string,
    policy: EffectiveProviderExecutionPolicy,
  ): string {
    // 默认 allow 不改变既有作用域摘要，旧加密映射与原生窗口仍可读取。
    const { media, ...legacyPrivacy } = policy.privacy;
    return createHash("sha256")
      .update(
        JSON.stringify([scope, providerId, media === "allow" ? legacyPrivacy : policy.privacy]),
      )
      .digest("hex");
  }
  async get(
    scope: PrivacyExecutionScope,
    key: string,
    policy: EffectiveProviderExecutionPolicy,
  ): Promise<PrivacyEngine> {
    // 无会话辅助调用没有可恢复历史；显式单次映射不创建聊天，也不是持久化错误后的降级。
    if (scope.lifetime === "request") {
      if (!scope.requestId)
        throw new Error("Request privacy scope requires an invocation identity");
      return new PrivacyEngine(policy.privacy);
    }
    let pending = this.states.get(key);
    if (!pending) {
      if (this.states.size >= 128)
        throw new Error(
          "Privacy scope budget exceeded; reopen the session to restore persisted scopes",
        );
      pending = this.load(scope, key, policy);
      this.states.set(key, pending);
      void pending.catch(() => {
        if (this.states.get(key) === pending) this.states.delete(key);
      });
    }
    return pending;
  }
  private async load(
    scope: PrivacyExecutionScope,
    key: string,
    policy: EffectiveProviderExecutionPolicy,
  ) {
    if (!this.store.sessionEntries || !this.store.saveSessionEntry)
      throw new Error("Privacy requires durable session recovery storage");
    const rows = await this.store.sessionEntries({
      sessionID: scope.sessionId as never,
      type: `${TYPE}/${key}`,
      limit: 1,
    });
    if (!rows.length) return new PrivacyEngine(policy.privacy);
    const row = rows[0]!;
    const data = row.data as { encrypted?: unknown } | null;
    if (
      row.sessionID !== scope.sessionId ||
      row.type !== `${TYPE}/${key}` ||
      typeof data?.encrypted !== "string" ||
      !data.encrypted.startsWith("enc:lcode:v2:")
    )
      throw new Error("Invalid privacy recovery entry");
    const plain = (await this.cipher()).decrypt(data.encrypted);
    try {
      const state = JSON.parse(plain) as { scope: string; engine: PrivacyEngineState };
      if (state.scope !== key) throw new Error("Privacy recovery scope mismatch");
      return PrivacyEngine.restore(policy.privacy, state.engine);
    } catch {
      throw new Error("Invalid privacy recovery state");
    }
  }
  async persist(
    scope: PrivacyExecutionScope,
    key: string,
    engine: PrivacyEngine,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (scope.lifetime === "request") return;
    const previous = this.writes.get(key) ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(async () => {
        signal?.throwIfAborted();
        const encrypted = (await this.cipher()).encrypt(
          JSON.stringify({ scope: key, engine: engine.snapshot() }),
        );
        signal?.throwIfAborted();
        const now = Date.now();
        await this.store.saveSessionEntry!({
          id: `${TYPE}/${key}`,
          sessionID: scope.sessionId as never,
          type: `${TYPE}/${key}`,
          touchSession: false,
          time: { created: now, updated: now },
          data: { version: 1, encrypted },
        });
        signal?.throwIfAborted();
      });
    this.writes.set(key, task);
    try {
      await task;
    } finally {
      if (this.writes.get(key) === task) this.writes.delete(key);
    }
  }
}
