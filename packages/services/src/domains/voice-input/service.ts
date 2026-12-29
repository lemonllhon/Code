import { join } from "node:path";
import { getAppConfigDir } from "#src/foundation/paths.js";
import { checkedUrl, createVoiceConfig } from "./config.js";
import { createVoiceOwner } from "./host.js";
import { openFunAsr } from "./funasr.js";
import { createLocalModels } from "./local.js";
import { VoiceError, type OpenVoice } from "./ports.js";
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
  const resolve: OpenVoice = async (c, o) => {
    if (c.funasr) return openFunAsr(checkedUrl(c.funasr.url, true), o);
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
  const open = options.open ?? resolve;
  owner = createVoiceOwner({
    config,
    models,
    open,
    binding: providers.binding,
    openProbe: (c, o, stamp) => (stamp ? providers.open(c, o.signal, stamp, true) : open(c, o)),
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
