import assert from "node:assert/strict";
import test from "node:test";
import { VSBuffer } from "../src/buffer.js";
import { Emitter } from "../src/foundation.js";
import { PersistentProtocol } from "../src/persistent-protocol.js";
import {
  ManagedRemoteConnection,
  RemoteAgentConnection,
  RemoteAuthorityResolverService,
  RemoteConnectionType,
  RemoteSocketFactoryService,
} from "../src/remote.js";
import {
  ChunkStream,
  HEADER_SIZE,
  MAX_SOCKET_PAYLOAD_BYTES,
  SocketProtocol,
} from "../src/protocol.js";

test("stream consumes empty, fragmented and coalesced reads in order", () => {
  const stream = new ChunkStream();
  assert.equal(stream.read(0)?.byteLength, 0);
  for (const chunk of ["12", "", "3", "45", "6789"]) stream.acceptChunk(VSBuffer.fromString(chunk));
  stream.skip(1);
  assert.equal(stream.peek(4)?.toString(), "2345");
  assert.equal(stream.read(5)?.toString(), "23456");
  assert.equal(stream.read(3)?.toString(), "789");
  assert.equal(stream.byteLength, 0);
});

for (const Protocol of [SocketProtocol, PersistentProtocol]) {
  test(`${Protocol.name} rejects an oversized fragmented header before accepting a body`, () => {
    const data = new Emitter<VSBuffer>();
    const close = new Emitter<void>();
    let ends = 0;
    const protocol = new Protocol({
      onData: data.event,
      onClose: close.event,
      onEnd: close.event,
      write() {},
      drain: async () => {},
      dispose() {},
      end() {
        ends++;
      },
    });
    try {
      const header = VSBuffer.alloc(HEADER_SIZE);
      header.writeUInt32BE(MAX_SOCKET_PAYLOAD_BYTES + 1, 9);
      data.fire(header.slice(0, 8));
      assert.equal(ends, 0);
      data.fire(header.slice(8));
      data.fire(header);
      assert.equal(ends, 1);
    } finally {
      protocol.dispose();
    }
  });
}
test("a terminal protocol failure disconnects its client and cancels a pending reconnect", async () => {
  const resolvers = new RemoteAuthorityResolverService();
  const factories = new RemoteSocketFactoryService();
  const data = new Emitter<VSBuffer>();
  const close = new Emitter<void>();
  let count = 0;
  resolvers.registerResolver("fixture", {
    resolve: async (authority) => ({
      authority,
      connectTo: new ManagedRemoteConnection(1),
      connectionToken: "a+b",
    }),
  });
  factories.register(RemoteConnectionType.Managed, {
    supports: () => true,
    async connect(_to, _path, query) {
      count++;
      assert.equal(new URLSearchParams(query).get("token"), "a+b");
      return {
        onData: data.event,
        onClose: close.event,
        onEnd: close.event,
        write() {},
        drain: async () => {},
        dispose() {},
        end() {},
      };
    },
  });
  const manager = new RemoteAgentConnection("fixture+local", resolvers, factories);
  const states: string[] = [];
  manager.onDidStateChange((state) => states.push(state.type));
  try {
    await manager.connect();
    close.fire();
    const header = VSBuffer.alloc(HEADER_SIZE);
    header.writeUInt32BE(MAX_SOCKET_PAYLOAD_BYTES + 1, 9);
    data.fire(header);
    await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual(states, ["connected", "reconnecting", "disconnected"]);
    assert.equal(count, 1);
  } finally {
    manager.dispose();
  }
});
