import type { IVoiceInputService } from "@lcode/services";
import { useVoiceInputStore } from "./voiceInputStore.js";
import type { VoiceDictationStartRequest, VoiceInputAdapter } from "./voiceInputTypes.js";

type Snapshot = Awaited<ReturnType<IVoiceInputService["getSnapshot"]>>;
type Subscription = { dispose: () => void };

/** 每个根连接一个适配器。只更新投影，不恢复浏览器端检测，也不把配置作为听写授权交给 Host。 */
export function createVoiceHostAdapter(service: IVoiceInputService) {
  let active: VoiceDictationStartRequest | undefined;
  let attemptGeneration = 0,
    lastSeq = -1;
  let disposed = false;
  let serverLocal = false;
  let generation = 0;
  let request = 0;
  let saves = Promise.resolve();
  const subscriptions: Subscription[] = [];
  const project = (snapshot: Snapshot) => {
    if (disposed) return;
    serverLocal = snapshot.isServerLocal;
    const { revision, channels, localModels } = snapshot;
    useVoiceInputStore.setState({ hostState: "ready", revision, channels, localModels });
  };
  const refresh = async () => {
    if (disposed) return;
    const current = ++request;
    try {
      const snapshot = await service.getSnapshot();
      if (current === request) project(snapshot);
    } catch {
      if (!disposed && current === request)
        useVoiceInputStore.setState({ hostState: "failed", channels: [], localModels: [] });
    }
  };
  const changeConfig: NonNullable<VoiceInputAdapter["changeConfig"]> = (edit, credential) => {
    // 按已确认的最新修订号顺序写入。外部窗口发生冲突时重读，不把旧的授权自动重放。
    const generationAtRequest = generation;
    const write = saves.then(async () => {
      const state = useVoiceInputStore.getState();
      if (disposed || state.hostState !== "ready" || generationAtRequest !== generation)
        throw Error("Voice configuration changed");
      try {
        const snapshot = await service.saveConfig(state.revision, edit(state.channels), credential);
        if (disposed) return;
        if (snapshot.revision >= useVoiceInputStore.getState().revision) project(snapshot);
        await refresh();
      } catch (error) {
        generation++;
        await refresh();
        throw error;
      }
    });
    saves = write.catch(() => undefined);
    return write;
  };
  const adapter = {
    kind: "host",
    get isServerLocal() {
      return serverLocal;
    },
    async connect() {
      subscriptions.push(
        service.onDidChangeVoice(() => {
          void refresh();
        }),
      );
      subscriptions.push(
        service.onDidDictation((event) => {
          if (!active || disposed || active.attemptId !== event.attemptId) return;
          if (event.generation < attemptGeneration) return;
          if (event.generation > attemptGeneration) {
            attemptGeneration = event.generation;
            lastSeq = -1;
          }
          if ("seq" in event) {
            if (event.seq <= lastSeq) return;
            lastSeq = event.seq;
          }
          const recipient = active;
          if (event.type === "error" || event.type === "final") active = undefined;
          recipient.onEvent(event);
        }),
      );
      useVoiceInputStore.setState({
        hostState: "loading",
        channels: [],
        localModels: [],
        hasRecentPassedProbe: false,
      });
      await refresh();
    },
    refresh,
    changeConfig,
    async probeChannel(channel, revision, paidConfirmed) {
      await saves;
      try {
        const result = await service.probeChannel(channel.id, revision, paidConfirmed);
        if (!disposed && result.ok) useVoiceInputStore.setState({ hasRecentPassedProbe: true });
        return result;
      } finally {
        await refresh();
      }
    },
    async startDictation(input) {
      if (disposed || active) throw Error("Voice busy");
      active = input;
      attemptGeneration = 0;
      lastSeq = -1;
      await saves;
      if (disposed || active !== input) return;
      try {
        await service.startDictation(input.attemptId, input.targetKey);
      } catch (error) {
        if (active === input) active = undefined;
        void refresh();
        throw error;
      }
    },
    async pushAudio(id, seq, data) {
      if (active?.attemptId === id && !disposed) await service.pushAudio(id, seq, data);
    },
    async finishDictation(id) {
      if (active?.attemptId === id && !disposed) await service.finishDictation(id);
    },
    async cancelDictation(id) {
      if (active?.attemptId !== id) return;
      active = undefined;
      await service.cancelDictation(id);
    },
    async downloadLocalModel(id) {
      try {
        return await service.downloadLocalModel(id);
      } finally {
        await refresh();
      }
    },
    async cancelLocalModelDownload(id) {
      try {
        await service.cancelLocalModelDownload(id);
      } finally {
        await refresh();
      }
    },
    async deleteLocalModel(id) {
      try {
        return await service.deleteLocalModel(id);
      } finally {
        await refresh();
      }
    },
    dispose() {
      disposed = true;
      if (active) void service.cancelDictation(active.attemptId).catch(() => undefined);
      active = undefined;
      for (const sub of subscriptions) sub.dispose();
      useVoiceInputStore.setState({
        hostState: "idle",
        channels: [],
        localModels: [],
        hasRecentPassedProbe: false,
      });
      useVoiceInputStore.getState().resetDictation();
    },
  } satisfies VoiceInputAdapter & { connect(): Promise<void>; dispose(): void };
  return adapter;
}
