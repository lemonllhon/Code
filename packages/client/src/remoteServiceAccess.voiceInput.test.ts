import assert from "node:assert/strict";
import test from "node:test";
import { Event, type IChannel, type IChannelClient } from "@lcode/rpc";
import { RemoteServiceAccess } from "./remoteServiceAccess.js";
import { connectViaWebSocket } from "./websocket.js";

test(
  "a lost Web connection rejects unconfirmed audio and never queues it for another connection",
  { timeout: 4000 },
  async (t) => {
    const original = globalThis.WebSocket;
    class Socket extends EventTarget {
      constructor() {
        super();
        queueMicrotask(() => this.dispatchEvent(new globalThis.Event("open")));
      }
    }
    t.after(() => {
      globalThis.WebSocket = original;
    });
    globalThis.WebSocket = Socket as unknown as typeof WebSocket;
    let socket: WebSocket | undefined;
    const services = await connectViaWebSocket("ws://127.0.0.1/ws", {
      voiceInput: true,
      onOpenSocket: (ws) => {
        socket = ws;
      },
    });
    assert.ok(socket && services.voiceInputService);
    const pending = services.voiceInputService.pushAudio("attempt", 0, new Uint8Array([1, 2]));
    socket.dispatchEvent(new globalThis.Event("close"));
    await assert.rejects(pending, /connection closed/);
    await assert.rejects(services.voiceInputService.finishDictation("attempt"), /disposed/);
  },
);

test("voice RPC is absent by default and workspace-scoped facades never forward dictation", async () => {
  const calls: unknown[] = [];
  const client: IChannelClient = {
    getChannel<T extends IChannel>(name: string): T {
      return {
        call: async (command: string, args: unknown) => {
          calls.push([name, command, args]);
        },
        listen: () => Event.None,
      } as unknown as T;
    },
  };
  assert.equal(new RemoteServiceAccess(client).voiceInputService, undefined);
  const root = new RemoteServiceAccess(client, { voiceInput: true });
  const pcm = new Uint8Array([1, 2, 3, 4]);
  assert.ok(root.voiceInputService);
  await root.voiceInputService.pushAudio("attempt", 0, pcm);
  assert.deepEqual(calls, [["voice-input", "pushAudio", ["attempt", 0, pcm]]]);
  assert.equal(root.createWorkspaceServiceAccessor({ kind: "local" }).voiceInputService, undefined);
});
