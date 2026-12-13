import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import {
  BinaryReader,
  BinaryWriter,
  OP_REQ_ABORT,
  OP_REQ_BOOT,
  OP_REQ_META,
  OP_REQ_UPSTREAM,
  OP_RES_BOOT,
  OP_RES_META,
  OP_TUNNEL_REQ,
  OP_UP_CHUNK,
  OP_UP_END,
  OP_UP_ERR,
  OP_UP_HEAD,
  type StreamFrameCipher,
  computeStaticCoupledProof,
  deriveClientSessionCiphers,
} from "./crypto-frame.js";

export interface UpstreamCallbacks {
  onHead(status: number, headers: [string, string][]): void;
  onChunk(chunk: Uint8Array): void;
  onEnd(): void;
  onError(message: string, isAbort: boolean): void;
  onTunnel?(expanded: {
    url: string;
    method: string;
    headers: [string, string][];
    body: Buffer;
  }): void;
}

export class SealProcessClient {
  readonly #child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly #exitPromise: Promise<number | null>;
  #tx?: StreamFrameCipher;
  #rx?: StreamFrameCipher;
  #handshakeDone = false;
  #closed = false;
  #seq = 0;
  #buffer: Buffer = Buffer.alloc(0);

  readonly #handshakeWaiter: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: Error) => void;
  };
  readonly #pendingBoot = new Map<
    number,
    { resolve: (v: { js: Buffer; bootJson: Buffer }) => void; reject: (e: Error) => void }
  >();
  readonly #pendingMeta = new Map<
    number,
    { resolve: (v: { ok: boolean; svc: string }) => void; reject: (e: Error) => void }
  >();
  readonly #pendingUpstreams = new Map<number, UpstreamCallbacks>();

  constructor(binaryPath: string, staticProofOverride?: Uint8Array) {
    let hsResolve!: () => void;
    let hsReject!: (err: Error) => void;
    const hsPromise = new Promise<void>((res, rej) => {
      hsResolve = res;
      hsReject = rej;
    });
    this.#handshakeWaiter = { promise: hsPromise, resolve: hsResolve, reject: hsReject };

    const staticProof = staticProofOverride
      ? Buffer.from(staticProofOverride)
      : computeStaticCoupledProof();
    if (staticProof.length !== 32) {
      throw new Error("Invalid handshake proof size");
    }

    this.#child = spawn(binaryPath, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#child.stderr.resume();

    this.#exitPromise = new Promise<number | null>((resolve) => {
      this.#child.once("exit", (code) => {
        this.#failAll(new Error(`Sealed runtime exited (${code ?? "signal"})`));
        resolve(code);
      });
    });

    this.#child.once("error", (err) => {
      this.#failAll(err instanceof Error ? err : new Error(String(err)));
    });

    this.#child.stdout.on("data", (chunk: Buffer) => {
      try {
        this.#onStdoutData(chunk, staticProof);
      } catch (err) {
        this.#failAll(err instanceof Error ? err : new Error(String(err)));
        this.#child.kill();
      }
    });
  }

  #onStdoutData(chunk: Buffer, staticProof: Buffer): void {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);

    while (this.#buffer.length >= 4) {
      const len = this.#buffer.readUInt32BE(0);
      if (len > 64 * 1024 * 1024) {
        throw new Error("E_SEAL_PACKET_OVERSIZE");
      }
      if (this.#buffer.length < 4 + len) return;

      const body = Buffer.from(this.#buffer.subarray(4, 4 + len));
      this.#buffer = this.#buffer.subarray(4 + len);

      if (!this.#handshakeDone) {
        if (body.length !== 32) {
          throw new Error("E_SEAL_HANDSHAKE_NONCE");
        }
        const clientNonce = randomBytes(32);
        const ciphers = deriveClientSessionCiphers(staticProof, body, clientNonce);
        this.#tx = ciphers.tx;
        this.#rx = ciphers.rx;
        this.#handshakeDone = true;

        const reply = Buffer.allocUnsafe(68);
        reply.writeUInt32BE(64, 0);
        staticProof.copy(reply, 4);
        clientNonce.copy(reply, 36);
        staticProof.fill(0);
        clientNonce.fill(0);
        this.#child.stdin.write(reply);
        reply.fill(0);
        this.#handshakeWaiter.resolve();
        continue;
      }

      const decoded = this.#rx!.decode(body);
      this.#dispatchFrame(decoded.opcode, decoded.payload);
    }
  }

  #dispatchFrame(opcode: number, payload: Buffer): void {
    const r = new BinaryReader(payload);
    const reqId = r.getU32();

    if (opcode === OP_RES_BOOT) {
      const js = Buffer.from(r.getBytes());
      const bootJson = Buffer.from(r.getBytes());
      const waiter = this.#pendingBoot.get(reqId);
      this.#pendingBoot.delete(reqId);
      waiter?.resolve({ js, bootJson });
      return;
    }

    if (opcode === OP_RES_META) {
      const ok = r.getU8() === 1;
      const svc = r.getStr();
      const waiter = this.#pendingMeta.get(reqId);
      this.#pendingMeta.delete(reqId);
      waiter?.resolve({ ok, svc });
      return;
    }

    const up = this.#pendingUpstreams.get(reqId);
    if (!up) return;

    if (opcode === OP_UP_HEAD) {
      const status = r.getU16();
      const headers = r.getHeaders();
      up.onHead(status, headers);
    } else if (opcode === OP_UP_CHUNK) {
      up.onChunk(Buffer.from(r.getBytes()));
    } else if (opcode === OP_UP_END) {
      this.#pendingUpstreams.delete(reqId);
      up.onEnd();
    } else if (opcode === OP_UP_ERR) {
      const isAbort = r.getU8() === 1;
      const msg = r.getStr();
      this.#pendingUpstreams.delete(reqId);
      up.onError(msg, isAbort);
    } else if (opcode === OP_TUNNEL_REQ) {
      this.#pendingUpstreams.delete(reqId);
      const url = r.getStr();
      const method = r.getStr();
      const headers = r.getHeaders();
      const body = Buffer.from(r.getBytes());
      if (up.onTunnel) {
        up.onTunnel({ url, method, headers, body });
      } else {
        up.onError("E_TUNNEL_DISABLED", false);
      }
    }
  }

  #sendFrame(opcode: number, payload: Uint8Array): void {
    if (this.#closed || !this.#tx) {
      throw new Error("Sealed runtime is not connected");
    }
    const wire = this.#tx.encode(opcode, payload);
    this.#child.stdin.write(wire);
  }

  async ready(): Promise<void> {
    await this.#handshakeWaiter.promise;
  }

  async requestBoot(): Promise<{ js: Buffer; bootJson: Buffer }> {
    await this.ready();
    const id = ++this.#seq;
    const w = new BinaryWriter();
    w.putU32(id);
    return new Promise((resolve, reject) => {
      this.#pendingBoot.set(id, { resolve, reject });
      try {
        this.#sendFrame(OP_REQ_BOOT, w.finish());
      } catch (err) {
        this.#pendingBoot.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async requestMeta(origin: string, svc: string): Promise<{ ok: boolean; svc: string }> {
    await this.ready();
    const id = ++this.#seq;
    const w = new BinaryWriter();
    w.putU32(id);
    w.putStr(origin);
    w.putStr(svc);
    return new Promise((resolve, reject) => {
      this.#pendingMeta.set(id, { resolve, reject });
      try {
        this.#sendFrame(OP_REQ_META, w.finish());
      } catch (err) {
        this.#pendingMeta.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  startUpstream(
    params: {
      mode: 0 | 1;
      sealUrl: string;
      method: string;
      headers: Readonly<Record<string, string>>;
      body: Uint8Array;
      proxyUrl: string;
      caPem: Uint8Array;
    },
    callbacks: UpstreamCallbacks,
  ): () => void {
    const id = ++this.#seq;
    this.#pendingUpstreams.set(id, callbacks);
    const w = new BinaryWriter();
    w.putU32(id);
    w.putU8(params.mode);
    w.putStr(params.sealUrl);
    w.putStr(params.method);
    w.putHeaders(params.headers);
    w.putBytes(params.body);
    w.putStr(params.proxyUrl);
    w.putBytes(params.caPem);

    try {
      this.#sendFrame(OP_REQ_UPSTREAM, w.finish());
    } catch (err) {
      this.#pendingUpstreams.delete(id);
      callbacks.onError(err instanceof Error ? err.message : String(err), false);
    }

    return () => {
      if (!this.#pendingUpstreams.delete(id) || this.#closed || !this.#tx) return;
      const aw = new BinaryWriter();
      aw.putU32(id);
      try {
        this.#sendFrame(OP_REQ_ABORT, aw.finish());
      } catch {
        // 进程已关闭时忽略取消帧发送错误
      }
    };
  }

  #failAll(err: Error): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#handshakeWaiter.reject(err);
    for (const waiter of this.#pendingBoot.values()) waiter.reject(err);
    this.#pendingBoot.clear();
    for (const waiter of this.#pendingMeta.values()) waiter.reject(err);
    this.#pendingMeta.clear();
    for (const up of this.#pendingUpstreams.values()) up.onError(err.message, false);
    this.#pendingUpstreams.clear();
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  async close(): Promise<void> {
    this.#failAll(new Error("Sealed runtime disposed"));
    try {
      this.#child.stdin.end();
    } catch {
      // ignore
    }
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      this.#child.kill();
    }
    await Promise.race([
      this.#exitPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 1_000).unref()),
    ]);
  }
}
