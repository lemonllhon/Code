import { ChannelClient, ChannelServer, ProxyChannel, SocketProtocol } from "@lcode/rpc";
import { PROVIDER_ACCOUNT_RELAY_CHANNEL } from "@lcode/shared";
import { PROJECT_PROMPT_SETTINGS_CHANNEL } from "@lcode/services/node";
import type { ConnectOptions } from "./connect.js";

export function createDesktopRelayServer(
  protocol: SocketProtocol,
  client: ChannelClient,
  options?: ConnectOptions,
) {
  if (!options?.projectPromptSettings && !options?.providerAccountRelay) return;
  const server = new ChannelServer(protocol, "trusted-remote", 1000, true);
  if (options.providerAccountRelay)
    server.registerChannel(
      PROVIDER_ACCOUNT_RELAY_CHANNEL,
      ProxyChannel.fromService(options.providerAccountRelay.service),
    );
  if (options.projectPromptSettings) {
    const channel = ProxyChannel.fromService(options.projectPromptSettings);
    server.registerChannel(PROJECT_PROMPT_SETTINGS_CHANNEL, {
      call(context, command, args) {
        if (command !== "combination") throw new Error("Unknown project settings command");
        return channel.call(context, command, args);
      },
      listen() {
        throw new Error("Project settings has no events");
      },
    });
  }
  // 远端反向 client 就绪后才发送 Initialize，避免首个请求丢失。
  client.onDidInitialize(() => server.ready());
  return server;
}
