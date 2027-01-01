import { join } from "node:path";
import { getAppConfigDir } from "#src/foundation/paths.js";
import { allowed, checkedUrl, createVoiceConfig, identity } from "./config.js";
import type { VoiceChannelConfig } from "./contract.js";
import { createVoiceOwner } from "./host.js";
import { openFunAsr } from "./funasr.js";
import { createLocalModels } from "./local.js";
import { VoiceError, type OpenVoice, type VoiceOpenOptions } from "./ports.js";
import { voiceProviders, type ProviderOptions } from "./provider.js";

export function createVoiceInputHost(
  options: ProviderOptions & { root?: string; open?: OpenVoice },
) {
  const root = options.root ?? join(getAppConfigDir(), "voice");
  let owner: ReturnType<typeof createVoiceOwner> | undefined;
  const notify = () => owner?.notify();
  const config = createVoiceConfig(root, notify);
  const models = createLocalModels(join(root, "models"), notify);
  const providers = voiceProviders(config, options);
  const resolve = async (c: VoiceChannelConfig, o: VoiceOpenOptions, probeOnly = false) => {
    if (c.kind === "funasr" && c.funasr) {
      const endpoint = new URL(checkedUrl(c.funasr.url, true));
      if (c.funasr.credentialConfigured) {
        if (endpoint.protocol !== "wss:") throw new VoiceError("backend_unavailable", true);
        const state = await config.read();
        const token = await config.decrypt(state, c.id).catch(() => {
          throw new VoiceError("backend_unavailable", true);
        });
        // 解密期间可能换址、更新令牌或撤权。仅向同一版本的接收方提交凭据。
        const latest = await config.read();
        const current = latest.channels.find((item) => item.id === c.id);
        if (
          !current ||
          current.configRevision !== c.configRevision ||
          identity(current) !== identity(c) ||
          state.encrypted[c.id] !== latest.encrypted[c.id] ||
          (!probeOnly && !allowed(current))
        )
          throw new VoiceError("aborted");
        if (!token) throw new VoiceError("backend_unavailable", true);
        endpoint.searchParams.set("token", token);
      }
      return openFunAsr(endpoint.href, o);
    }
    if (c.local) {
      const installed = (await models.list()).some(
        (m) =>
          m.id === c.local?.modelId && m.revision === c.local.revision && m.status === "downloaded",
      );
      if (installed) return models.open(c.local.modelId, o);
    }
    if (c.aiProvider) {
      const stamp = (await config.read()).bindings[c.id];
      if (stamp) return providers.open(c, o.signal, stamp);
    }
    throw new VoiceError("backend_unavailable", true);
  };
  const open: typeof resolve = options.open ?? resolve;
  owner = createVoiceOwner({
    config,
    models,
    open,
    binding: providers.binding,
    openProbe: (c, o, stamp) =>
      stamp ? providers.open(c, o.signal, stamp, true) : open(c, o, true),
  });
  const unsubscribe = options.providerRuntime?.registryService.onDidChange(notify);
  const active = owner;
  return {
    attach: active.attach,
    dispose: () => {
      unsubscribe?.();
      active.dispose();
    },
  };
}
