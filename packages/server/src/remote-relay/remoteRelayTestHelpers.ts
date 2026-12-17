import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import WebSocket from "ws";
import { sha256Hex } from "./index.js";

export const TEST_RELAY_ACCESS_KEY = "self-hosted-access-key-at-least-32-chars-long";
export const TEST_RELAY_HOST_TOKEN = "h".repeat(43);

function encodeUstarTarGzip(entries: Array<{ path: string; content: string }>): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.content, "utf8");
    const header = Buffer.alloc(512, 0);
    header.write(entry.path, 0, 100, "utf8");
    header.write("0000644\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${body.byteLength.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // regular file '0'
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) {
      checksum += header[i] ?? 0;
    }
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    chunks.push(header, body);
    const remainder = body.byteLength % 512;
    if (remainder !== 0) {
      chunks.push(Buffer.alloc(512 - remainder, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

export async function buildRelayBundleArchive(params: {
  rootDir: string;
  version: string;
  serverCode: string;
  indexHtml: string;
  assets?: Record<string, string>;
}) {
  const serverRuntimeSha256 = sha256Hex(params.serverCode);
  const webAssetsSha256 = sha256Hex(params.indexHtml + JSON.stringify(params.assets ?? {}));
  const meta = {
    schemaVersion: 1,
    version: params.version,
    proto: 1,
    serverRuntimeSha256,
    webAssetsSha256,
  };
  const entries: Array<{ path: string; content: string }> = [
    { path: "bundle-meta.json", content: JSON.stringify(meta) },
    { path: "public/index.html", content: params.indexHtml },
    { path: "server/relay-server.cjs", content: params.serverCode },
  ];
  for (const [name, content] of Object.entries(params.assets ?? {})) {
    entries.push({ path: `public/assets/${name}`, content });
  }
  const bytes = encodeUstarTarGzip(entries);
  const archivePath = join(params.rootDir, `lcode-remote-relay-v${params.version}.tar.gz`);
  await writeFile(archivePath, bytes);
  const sha256 = sha256Hex(bytes);
  return { meta, archivePath, bytes, bundleSha256: sha256, bundleSize: bytes.byteLength };
}

export function openRelayTestWs(
  url: string,
  headers?: Record<string, string>,
): Promise<{
  ws: WebSocket;
  nextJson: () => Promise<Record<string, unknown>>;
  nextBinary: () => Promise<Uint8Array>;
  waitClose: () => Promise<{ code: number; reason: string }>;
}> {
  return new Promise((resolveOpen, rejectOpen) => {
    const ws = new WebSocket(url, { headers });
    const jsonQueue: Record<string, unknown>[] = [];
    const jsonWaiters: Array<(frame: Record<string, unknown>) => void> = [];
    const binQueue: Uint8Array[] = [];
    const binWaiters: Array<(bytes: Uint8Array) => void> = [];
    let closeInfo: { code: number; reason: string } | null = null;
    const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? new Uint8Array(data)
          : new Uint8Array(data as ArrayBuffer);
        const waiter = binWaiters.shift();
        if (waiter) waiter(buf);
        else binQueue.push(buf);
      } else {
        const parsed = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
        const waiter = jsonWaiters.shift();
        if (waiter) waiter(parsed);
        else jsonQueue.push(parsed);
      }
    });
    ws.once("close", (code, reasonBuf) => {
      closeInfo = { code, reason: reasonBuf.toString("utf8") };
      while (closeWaiters.length) closeWaiters.shift()!(closeInfo);
    });
    ws.once("open", () => {
      resolveOpen({
        ws,
        nextJson: () =>
          jsonQueue.length
            ? Promise.resolve(jsonQueue.shift()!)
            : new Promise((r) => jsonWaiters.push(r)),
        nextBinary: () =>
          binQueue.length
            ? Promise.resolve(binQueue.shift()!)
            : new Promise((r) => binWaiters.push(r)),
        waitClose: () =>
          closeInfo ? Promise.resolve(closeInfo) : new Promise((r) => closeWaiters.push(r)),
      });
    });
    ws.once("unexpected-response", (_req, res) => {
      rejectOpen(new Error(`HTTP_${res.statusCode ?? 0}`));
    });
    ws.once("error", rejectOpen);
  });
}
