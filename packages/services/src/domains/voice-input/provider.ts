import { createHash } from "node:crypto";
import { isApiKeyAccess, resolveApiKeyAccessKeys } from "@lcode/provider";
import { resolveProviderNetworkOptions, type HostApiNetworkOptions } from "@lcode/provider-node";
import type { ProviderRuntime } from "#src/domains/providers/model-provider/providerRuntime.js";
import { allowed, checkedUrl, identity, type PrivateConfig, type VoiceConfig } from "./config.js";
import type { VoiceChannelConfig } from "./contract.js";
import { VoiceError, type VoiceRecognizer } from "./ports.js";

export type ProviderOptions = {
  providerRuntime?: Pick<ProviderRuntime, "start" | "fetchRelayedModel"> & {
    registryService: Pick<ProviderRuntime["registryService"], "getProvider" | "onDidChange">;
  };
  resolveDefaultNetwork?: () => Promise<HostApiNetworkOptions>;
};
const unavailable = () => new VoiceError("backend_unavailable", true);
function wav(frames: Uint8Array[]) {
  const pcm = Buffer.concat(frames);
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return new Blob([new Uint8Array(header), new Uint8Array(pcm)], { type: "audio/wav" });
}

export function batchRecognizer(
  model: string,
  send: (body: FormData, signal: AbortSignal) => Promise<Response>,
  signal: AbortSignal,
): VoiceRecognizer {
  const frames: Uint8Array[] = [];
  let sent = false;
  return {
    async push(bytes) {
      signal.throwIfAborted();
      frames.push(bytes);
    },
    async finish() {
      signal.throwIfAborted();
      if (sent) throw new VoiceError("unknown_paid_outcome");
      const form = new FormData();
      form.set("file", wav(frames), "dictation.wav");
      form.set("model", model);
      sent = true;
      try {
        const response = await send(form, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          if (response.status === 429) {
            const raw = response.headers.get("retry-after");
            const ms =
              raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw ?? "") - Date.now();
            throw new VoiceError(
              "rate_limited",
              false,
              Number.isFinite(ms) ? Math.max(60000, ms) : 60000,
            );
          }
          if (response.status >= 500 || response.status === 408)
            throw new VoiceError("unknown_paid_outcome");
          throw unavailable();
        }
        const reader = response.body?.getReader();
        if (!reader) throw new VoiceError("unknown_paid_outcome");
        const bytes: Uint8Array[] = [];
        let count = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            count += value.length;
            if (count > 256 * 1024) throw new VoiceError("unknown_paid_outcome");
            bytes.push(value);
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
        const data: unknown = JSON.parse(Buffer.concat(bytes).toString("utf8"));
        if (!data || typeof data !== "object" || !("text" in data) || typeof data.text !== "string")
          throw new VoiceError("unknown_paid_outcome");
        return data.text.trim();
      } catch (error) {
        if (signal.aborted) throw new VoiceError("aborted");
        // 请求送达后网络错误无法证明未扣费，不能把整段再发送给另一供应商。
        throw error instanceof VoiceError ? error : new VoiceError("unknown_paid_outcome");
      }
    },
    close() {
      frames.length = 0;
    },
  };
}

export function voiceProviders(
  config: VoiceConfig,
  { providerRuntime, resolveDefaultNetwork }: ProviderOptions,
) {
  async function resolve(c: VoiceChannelConfig, state: PrivateConfig) {
    const a = c.aiProvider;
    if (!a) throw unavailable();
    let url = a.apiBaseUrl ?? "";
    let key: string;
    let network: HostApiNetworkOptions = (await resolveDefaultNetwork?.()) ?? {};
    if (a.mode === "standalone") {
      key = await config.decrypt(state, c.id).catch(() => {
        throw unavailable();
      });
    } else {
      if (!providerRuntime || !a.providerId) throw unavailable();
      await providerRuntime.start();
      const registry = providerRuntime.registryService;
      const provider = registry.getProvider(a.providerId);
      if (
        !provider ||
        provider.providerId !== a.providerId ||
        !isApiKeyAccess(provider.config.access)
      )
        throw unavailable();
      const keys = resolveApiKeyAccessKeys(provider.config.access).filter(
        (k) => k.enabled !== false,
      );
      const selected = a.credentialId ? keys.find((k) => k.id === a.credentialId) : keys[0];
      if (!selected?.apiKey) throw unavailable();
      key = selected.apiKey;
      url = provider.config.api.baseUrl;
      network = resolveProviderNetworkOptions(provider.config.network, network);
    }
    const endpoint = new URL(checkedUrl(url));
    const base = endpoint.pathname.replace(/\/+$/, "");
    endpoint.pathname = (base || "/v1") + "/audio/transcriptions";
    const stamp = createHash("sha256")
      .update(JSON.stringify([endpoint.href, key, network, a.modelId]))
      .digest("hex");
    return { endpoint, key, stamp, network };
  }
  return {
    async binding(c: VoiceChannelConfig, state: PrivateConfig) {
      if (!c.aiProvider) return;
      return (await resolve(c, state)).stamp;
    },
    async open(c: VoiceChannelConfig, signal: AbortSignal, expected: string, probeOnly = false) {
      const state = await config.read();
      const auth = await resolve(c, state);
      if (auth.stamp !== expected) throw unavailable();
      return batchRecognizer(
        c.aiProvider!.modelId,
        async (body, requestSignal) => {
          const latest = await config.read();
          const current = latest.channels.find((item) => item.id === c.id);
          // 用户可能在录音时撤销授权，上传前必须直接核对磁盘，不能依赖文件变更通知先到。
          if (
            !current ||
            current.configRevision !== c.configRevision ||
            identity(current) !== identity(c) ||
            (!probeOnly && (!allowed(current) || latest.bindings[c.id] !== expected))
          )
            throw new VoiceError("aborted");
          const fresh = await resolve(current, latest);
          if (fresh.stamp !== expected) throw new VoiceError("aborted");
          requestSignal.throwIfAborted();
          const init: RequestInit = {
            method: "POST",
            redirect: "error",
            body,
            signal: requestSignal,
            headers: { authorization: "Bearer " + fresh.key },
          };
          return providerRuntime
            ? providerRuntime.fetchRelayedModel(fresh.network, fresh.endpoint, init)
            : fetch(fresh.endpoint, init);
        },
        signal,
      );
    },
  };
}
