// Darwin sys/un.h: SOL_LOCAL=0，LOCAL_PEERPID=2。只从活连接的内核凭据读 PID。
export async function macSocketPeerPid(socket) {
  const { default: koffi } = await import("koffi");
  const lib = koffi.load("/usr/lib/libSystem.B.dylib");
  const get = lib.func("int getsockopt(int, int, int, void *, void *)");
  const value = Buffer.alloc(4);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(4);
  const fd = socket._handle?.fd;
  if (
    !Number.isInteger(fd) ||
    fd < 0 ||
    get(fd, 0, 2, value, size) !== 0 ||
    size.readUInt32LE() !== 4 ||
    value.readInt32LE() <= 0
  ) {
    throw new Error("Cannot authenticate the macOS bootstrap peer.");
  }
  return value.readInt32LE();
}

export async function readBootstrapFrame(socket) {
  let bytes = Buffer.alloc(0);
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    if (bytes.length + chunk.length > 8192) throw new Error("Oversize Helper bootstrap frame.");
    bytes = Buffer.concat([bytes, chunk]);
    const end = bytes.indexOf(10);
    if (end < 0) continue;
    if (end !== bytes.length - 1) break;
    return JSON.parse(bytes.toString("utf8", 0, end));
  }
  throw new Error("Incomplete Helper bootstrap frame.");
}
