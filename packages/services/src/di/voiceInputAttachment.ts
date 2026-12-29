import {
  ProxyChannel,
  toDisposable,
  type Event,
  type IChannelServer,
  type IDisposable,
} from "@lcode/rpc";
import { IVoiceInputService } from "#src/domains/voice-input/contract.js";
import { registerServiceResourceDisposer } from "#src/foundation/lifecycle/serviceResourceLifecycle.js";
import type { ServiceCollection } from "./collection.js";

interface VoiceInputOwner {
  attach(isServerLocal: boolean): IVoiceInputService & IDisposable;
  dispose(): void;
}

// 不能用 ServiceCollection.register：它会向每个 relay、远程工作区和 stdio 暴露原始 owner。
const owners = new WeakMap<ServiceCollection, () => VoiceInputOwner>();
export function registerVoiceInputOwner(
  services: ServiceCollection,
  create: () => VoiceInputOwner,
) {
  let owner: VoiceInputOwner | undefined;
  owners.set(services, () => (owner ??= create()));
  registerServiceResourceDisposer(services, () => {
    owners.delete(services);
    owner?.dispose();
  });
}

type Scope =
  | { kind: "local" | "remote"; clientMode: "desktop-continuous" | "web-remote-replayable" }
  | { kind: "web-root" | "web-host" | "web-remote" };

const commands = new Set<string>([
  "getSnapshot",
  "saveConfig",
  "probeChannel",
  "startDictation",
  "pushAudio",
  "finishDictation",
  "cancelDictation",
  "downloadLocalModel",
  "cancelLocalModelDownload",
  "deleteLocalModel",
] satisfies (keyof IVoiceInputService)[]);

/** 调用方传入未经通用日志包装的连接级 Server，避免捕获识别正文、原始错误及音频帧。 */
export function attachVoiceInput(
  services: ServiceCollection,
  server: IChannelServer,
  scope: Scope,
): IDisposable | undefined {
  if (
    scope.kind !== "web-root" &&
    !(scope.kind === "local" && scope.clientMode === "desktop-continuous")
  )
    return;
  const connection = owners
    .get(services)?.()
    .attach(scope.kind === "web-root");
  if (!connection) return;
  let closed = false;
  // Host 失效通知由各连接共享。通用事件缓冲的寿命受 ChannelServer 隔离，
  // 听写则要求附件关闭时同步退订，不重放任何旧文字。
  const { onDidDictation, onDidChangeVoice, ...methods } = connection;
  const channel = ProxyChannel.fromService<string>(methods);
  const subscriptions = new Set<IDisposable>();
  function scoped<T>(source: Event<T>): Event<T> {
    return (listener) => {
      if (closed) throw new Error("Voice input connection closed");
      const sub = source(listener);
      subscriptions.add(sub);
      return toDisposable(() => {
        if (subscriptions.delete(sub)) sub.dispose();
      });
    };
  }
  const dispose = () => {
    if (closed) return;
    closed = true;
    for (const sub of subscriptions) sub.dispose();
    subscriptions.clear();
    connection.dispose();
  };
  try {
    server.registerChannel(IVoiceInputService.channelName, {
      call(context, command, arg, token) {
        if (closed || !commands.has(command))
          return Promise.reject(new Error("Voice input method unavailable"));
        return channel.call(context, command, arg, token);
      },
      listen<T>(_context: string, event: string) {
        if (event === "onDidDictation") return scoped(onDidDictation) as Event<T>;
        if (event === "onDidChangeVoice") return scoped(onDidChangeVoice) as Event<T>;
        throw new Error("Voice input event unavailable");
      },
    });
  } catch (error) {
    dispose();
    throw error;
  }
  return { dispose };
}
