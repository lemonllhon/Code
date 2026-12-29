import { Emitter } from "@lcode/rpc";
import { allowed, type VoiceConfig, type PrivateConfig } from "./config.js";
import type {
  IVoiceInputService,
  VoiceChannelConfig,
  VoiceDictationEvent,
  VoiceProbeResult,
} from "./contract.js";
import { createDictation, voiceError } from "./dictation.js";
import { createProbeAudio, matchesProbe } from "./sample.js";
import { VoiceError, type LocalModels, type OpenVoice } from "./ports.js";

type Runtime = {
  config: VoiceConfig;
  models: LocalModels;
  open: OpenVoice;
  openProbe: (...args: [...Parameters<OpenVoice>, string | undefined]) => ReturnType<OpenVoice>;
  binding: (channel: VoiceChannelConfig, state: PrivateConfig) => Promise<string | undefined>;
};
type Attempt = ReturnType<typeof createDictation>;
export function createVoiceOwner({ config, models, open, openProbe, binding }: Runtime) {
  const connections = new Set<{ dispose(): void }>();
  const running = new Set<Attempt>();
  const checks = new Map<string, AbortController>();
  const cooldowns = new Map<string, NodeJS.Timeout>();
  const change = new Emitter<void>();
  let disposed = false;
  function notify() {
    if (disposed) return;
    change.fire();
    if (running.size)
      void config.read().then(
        (s) => checkLive(s.channels),
        () => checkLive([]),
      );
  }
  function checkLive(channels: VoiceChannelConfig[]) {
    for (const a of running) a.check(channels);
  }
  function schedule(c: VoiceChannelConfig) {
    if (
      cooldowns.has(c.id) ||
      c.kind === "aiProvider" ||
      !c.enabled ||
      !c.probe.cooldownUntil ||
      disposed
    )
      return;
    const wait = Math.max(0, Date.parse(c.probe.cooldownUntil) - Date.now());
    const timer = setTimeout(
      () => {
        cooldowns.delete(c.id);
        if (disposed) return;
        void config
          .read()
          .then((s) => {
            const now = s.channels.find((x) => x.id === c.id);
            if (
              now?.enabled &&
              now.configRevision === c.configRevision &&
              now.probe.cooldownUntil === c.probe.cooldownUntil
            )
              return probe(c.id, c.configRevision, new AbortController());
            return undefined;
          })
          .catch(() => undefined);
      },
      Math.min(wait, 2147483647),
    );
    timer.unref();
    cooldowns.set(c.id, timer);
  }
  async function stateWithBindings() {
    const state = await config.read();
    for (const c of state.channels) {
      if (c.kind === "aiProvider" && c.probe.status === "passed") {
        const stamp = await binding(c, state).catch(() => undefined);
        if (!stamp || stamp !== state.bindings[c.id]) {
          await config.update((s) => {
            if (s.revision !== state.revision) return false;
            const item = s.channels.find((v) => v.id === c.id)!;
            item.probe = { status: "untested" };
            item.configRevision++;
            item.remoteConsentAccepted = false;
            item.enabled = false;
            delete s.bindings[c.id];
            return true;
          });
          return stateWithBindings();
        }
      }
      schedule(c);
    }
    return state;
  }
  async function probe(
    id: string,
    revision: number,
    controller: AbortController,
    paidConfirmed = false,
  ): Promise<VoiceProbeResult> {
    const state = await config.read();
    const c = state.channels.find((ch) => ch.id === id);
    if (
      !c ||
      revision !== c.configRevision ||
      checks.has(id) ||
      controller.signal.aborted ||
      disposed
    )
      return { ok: false, reason: "Voice settings changed or check in progress" };
    // 批量检测期间同一行可能被其它窗口改成付费服务，只有单项确认可以触发付费调用。
    if (c.kind === "aiProvider" && paidConfirmed !== true)
      return { ok: false, reason: "permission_denied" };
    checks.set(id, controller);
    const start = Date.now();
    let handler: Awaited<ReturnType<OpenVoice>> | undefined;
    let result: VoiceProbeResult;
    let stamp: string | undefined;
    let disconnected: Error | undefined;
    const failure = new AbortController();
    const signal = AbortSignal.any([controller.signal, failure.signal]);
    try {
      stamp = await binding(c, state);
      controller.signal.throwIfAborted();
      handler = await openProbe(
        c,
        // 服务断线应使原有通过状态失效。只有调用方撤销时才忽略检测结果。
        {
          signal,
          onInterim: () => {},
          onFailure: (error) => {
            disconnected = error;
            failure.abort();
          },
        },
        stamp,
      );
      const bytes = createProbeAudio();
      for (let offset = 0; offset < bytes.length; offset += 3200) {
        signal.throwIfAborted();
        await handler.push(bytes.subarray(offset, offset + 3200));
      }
      const text = await handler.finish();
      signal.throwIfAborted();
      if (!matchesProbe(text)) throw new VoiceError("backend_unavailable", true);
      if (stamp !== (await binding(c, state))) throw new VoiceError("backend_unavailable", true);
      result = { ok: true, latencyMs: Date.now() - start };
    } catch (error) {
      const err = voiceError(disconnected ?? error);
      result = {
        ok: false,
        unavailable: err.permanent,
        reason: err.code,
        latencyMs: Date.now() - start,
      };
    } finally {
      handler?.close();
      checks.delete(id);
    }
    if (disposed || controller.signal.aborted) return { ok: false, reason: "aborted" };
    const next = await config.record(
      c,
      {
        status: result.ok ? "passed" : result.unavailable ? "unavailable" : "failed",
        testedAt: new Date().toISOString(),
        latencyMs: result.latencyMs,
        testedRevision: revision,
        reason: result.reason,
      },
      result.ok ? stamp : undefined,
    );
    if (!next) return { ok: false, reason: "Voice settings changed" };
    clearTimeout(cooldowns.get(id));
    cooldowns.delete(id);
    return result;
  }
  async function markFailed(c: VoiceChannelConfig, err: VoiceError) {
    const updated = await config.record(c, {
      status: err.permanent ? "unavailable" : "failed",
      testedAt: new Date().toISOString(),
      testedRevision: c.configRevision,
      reason: err.code,
      cooldownUntil: err.permanent ? undefined : new Date(Date.now() + err.retryMs).toISOString(),
    });
    const failed = updated?.channels.find((ch) => ch.id === c.id);
    if (failed) schedule(failed);
  }
  function attach(isServerLocal: boolean): IVoiceInputService & { dispose(): void } {
    if (disposed) throw new Error("Voice service closed");
    const events = new Emitter<VoiceDictationEvent>();
    const scope = new AbortController();
    let attempt: Attempt | undefined;
    let pending: string | undefined;
    const requireAttempt = (id: string) => {
      if (!attempt || attempt.attemptId !== id) throw new Error("Inactive dictation");
      return attempt;
    };
    const getSnapshot = async () => {
      scope.signal.throwIfAborted();
      const { schemaVersion, revision, channels } = await stateWithBindings();
      return { schemaVersion, revision, channels, isServerLocal, localModels: await models.list() };
    };
    async function changeModel(id: string, remove: boolean) {
      scope.signal.throwIfAborted();
      try {
        if (remove) {
          const revoked = await config.update((s) => {
            let changed = false;
            for (const c of s.channels)
              if (c.local?.modelId === id) {
                c.configRevision++;
                c.probe = { status: "untested" };
                changed = true;
              }
            return changed;
          });
          // 先停止正在使用该模型的听写，避免退出事件被误判成可外发重试的故障。
          if (revoked) checkLive(revoked.channels);
          await models.remove(id);
        } else await models.download(id);
        return { ok: true };
      } catch {
        return {
          ok: false,
          error: remove ? "Model removal failed" : "Model download failed or cancelled",
        };
      } finally {
        notify();
      }
    }
    const service: IVoiceInputService & { dispose(): void } = {
      onDidDictation: events.event,
      onDidChangeVoice: change.event,
      getSnapshot,
      async saveConfig(expected, channels, credential) {
        scope.signal.throwIfAborted();
        await config.save(expected, channels, credential);
        const state = await getSnapshot();
        checkLive(state.channels);
        return state;
      },
      async probeChannel(id, revision, paidConfirmed) {
        scope.signal.throwIfAborted();
        const ctl = new AbortController();
        const abort = () => ctl.abort();
        scope.signal.addEventListener("abort", abort, { once: true });
        try {
          return await probe(id, revision, ctl, paidConfirmed);
        } finally {
          scope.signal.removeEventListener("abort", abort);
        }
      },
      async startDictation(attemptId, targetKey) {
        scope.signal.throwIfAborted();
        if (
          attempt ||
          pending ||
          typeof attemptId !== "string" ||
          !attemptId ||
          attemptId.length > 160 ||
          typeof targetKey !== "string" ||
          !targetKey ||
          targetKey.length > 16384
        )
          throw new Error("Invalid voice attempt");
        pending = attemptId;
        try {
          const state = await getSnapshot();
          if (scope.signal.aborted || pending !== attemptId) return;
          const channels = state.channels
            .filter(
              (c) =>
                allowed(c) &&
                (c.kind !== "local" ||
                  state.localModels.some(
                    (m) =>
                      m.id === c.local?.modelId &&
                      m.revision === c.local.revision &&
                      m.status === "downloaded",
                  )),
            )
            .filter((c, i) => i === 0 || c.allowAsFallback);
          if (!channels.length) throw new Error("No available voice service");
          const recording = createDictation({
            attemptId,
            channels,
            emit: (event) => events.fire(event),
            open,
            current: async () => (await stateWithBindings()).channels,
            failed: markFailed,
            done: () => {
              running.delete(recording);
              if (attempt === recording) attempt = undefined;
            },
          });
          attempt = recording;
          running.add(recording);
          pending = undefined;
          await recording.start();
        } finally {
          if (pending === attemptId) pending = undefined;
        }
      },
      async pushAudio(id, seq, bytes) {
        return requireAttempt(id).push(seq, bytes);
      },
      async finishDictation(id) {
        return requireAttempt(id).finish();
      },
      async cancelDictation(id) {
        if (pending === id) pending = undefined;
        if (attempt?.attemptId === id) attempt.cancel();
      },
      downloadLocalModel: (id) => changeModel(id, false),
      async cancelLocalModelDownload(id) {
        scope.signal.throwIfAborted();
        models.cancel(id);
      },
      deleteLocalModel: (id) => changeModel(id, true),
      dispose() {
        if (scope.signal.aborted) return;
        scope.abort();
        pending = undefined;
        attempt?.cancel();
        events.dispose();
        connections.delete(service);
      },
    };
    connections.add(service);
    return service;
  }
  return {
    notify,
    attach,
    dispose() {
      disposed = true;
      for (const connection of connections) connection.dispose();
      for (const controller of checks.values()) controller.abort();
      for (const timer of cooldowns.values()) clearTimeout(timer);
      cooldowns.clear();
      change.dispose();
      models.dispose();
      config.dispose();
    },
  };
}
