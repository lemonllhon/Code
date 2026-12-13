import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export const OP_REQ_BOOT = 0x11;
export const OP_REQ_META = 0x12;
export const OP_REQ_UPSTREAM = 0x13;
export const OP_REQ_ABORT = 0x14;

export const OP_RES_BOOT = 0x81;
export const OP_RES_META = 0x82;
export const OP_UP_HEAD = 0x83;
export const OP_UP_CHUNK = 0x84;
export const OP_UP_END = 0x85;
export const OP_UP_ERR = 0x86;
export const OP_TUNNEL_REQ = 0x90;

const MASK64 = 0xffffffffffffffffn;
const DOMAIN_WORDS = [
  0x6a09e667f3bcc908n,
  0xbb67ae8584caa73bn,
  0x3c6ef372fe94f82bn,
  0xa54ff53a5f1d36f1n,
] as const;

function u64(value: bigint): bigint {
  return value & MASK64;
}

function rotl64(value: bigint, shift: number): bigint {
  const s = BigInt(shift & 63);
  if (s === 0n) return value & MASK64;
  const v = value & MASK64;
  return ((v << s) | (v >> (64n - s))) & MASK64;
}

export function computeStaticCoupledProof(): Buffer {
  let a = DOMAIN_WORDS[0] ^ 0x517cc1b727220a95n;
  let b = DOMAIN_WORDS[1] ^ 0x9e3779b97f4a7c15n;
  let c = DOMAIN_WORDS[2] ^ 0xc2b2ae3d27d4eb4fn;
  let d = DOMAIN_WORDS[3] ^ 0x165667b19e3779f9n;

  for (let round = 0; round < 12; round += 1) {
    const rc = u64(BigInt(round + 1) * 0x9e3779b97f4a7c15n);
    a = u64(a + b + rc);
    d = rotl64(d ^ a, 16);
    c = u64(c + d);
    b = rotl64(b ^ c, 12);
    a = u64(a + b);
    d = rotl64(d ^ a, 8);
    c = u64(c + d);
    b = rotl64(b ^ c, 7);
  }

  const out = Buffer.alloc(32);
  out.writeBigUInt64LE(a, 0);
  out.writeBigUInt64LE(b, 8);
  out.writeBigUInt64LE(c, 16);
  out.writeBigUInt64LE(d, 24);
  return out;
}

export function chacha20Xor(
  key: Buffer,
  counter: number,
  nonce: Buffer,
  input: Uint8Array,
): Buffer {
  const state = new Uint32Array(16);
  const working = new Uint32Array(16);
  const blockBytes = new Uint8Array(working.buffer);

  state[0] = 0x61707865;
  state[1] = 0x3320646e;
  state[2] = 0x79622d32;
  state[3] = 0x6b206574;
  for (let i = 0; i < 8; i += 1) {
    state[4 + i] = key.readUInt32LE(i * 4);
  }
  state[12] = counter >>> 0;
  state[13] = nonce.readUInt32LE(0);
  state[14] = nonce.readUInt32LE(4);
  state[15] = nonce.readUInt32LE(8);

  const rol32 = (v: number, n: number) => ((v << n) | (v >>> (32 - n))) >>> 0;
  const qr = (w: Uint32Array, a: number, b: number, c: number, d: number) => {
    w[a] = (w[a]! + w[b]!) >>> 0;
    w[d] = rol32(w[d]! ^ w[a]!, 16);
    w[c] = (w[c]! + w[d]!) >>> 0;
    w[b] = rol32(w[b]! ^ w[c]!, 12);
    w[a] = (w[a]! + w[b]!) >>> 0;
    w[d] = rol32(w[d]! ^ w[a]!, 8);
    w[c] = (w[c]! + w[d]!) >>> 0;
    w[b] = rol32(w[b]! ^ w[c]!, 7);
  };

  const out = Buffer.allocUnsafe(input.length);
  let offset = 0;
  let blk = counter >>> 0;

  while (offset < input.length) {
    state[12] = blk >>> 0;
    working.set(state);
    for (let r = 0; r < 10; r += 1) {
      qr(working, 0, 4, 8, 12);
      qr(working, 1, 5, 9, 13);
      qr(working, 2, 6, 10, 14);
      qr(working, 3, 7, 11, 15);
      qr(working, 0, 5, 10, 15);
      qr(working, 1, 6, 11, 12);
      qr(working, 2, 7, 8, 13);
      qr(working, 3, 4, 9, 14);
    }
    for (let i = 0; i < 16; i += 1) {
      working[i] = (working[i]! + state[i]!) >>> 0;
    }
    const take = Math.min(64, input.length - offset);
    for (let i = 0; i < take; i += 1) {
      out[offset + i] = input[offset + i]! ^ blockBytes[i]!;
    }
    offset += take;
    blk = (blk + 1) >>> 0;
  }

  return out;
}

export class StreamFrameCipher {
  #seq = 0n;
  constructor(
    private readonly encKey: Buffer,
    private readonly macKey: Buffer,
  ) {}

  encode(opcode: number, payload: Uint8Array): Buffer {
    this.#seq += 1n;
    const seqBuf = Buffer.allocUnsafe(8);
    seqBuf.writeBigUInt64LE(this.#seq, 0);

    const plain = Buffer.allocUnsafe(1 + payload.byteLength);
    plain[0] = opcode & 0xff;
    Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(plain, 1);

    const nonce = Buffer.alloc(12);
    seqBuf.copy(nonce, 4);
    const cipher = chacha20Xor(this.encKey, 1, nonce, plain);
    plain.fill(0);

    const tag = createHmac("sha256", this.macKey)
      .update(seqBuf)
      .update(cipher)
      .digest()
      .subarray(0, 16);

    const wire = Buffer.allocUnsafe(4 + cipher.length + 16);
    wire.writeUInt32BE(cipher.length + 16, 0);
    cipher.copy(wire, 4);
    tag.copy(wire, 4 + cipher.length);
    return wire;
  }

  decode(frameBody: Buffer): { opcode: number; payload: Buffer } {
    if (frameBody.length < 17) {
      throw new Error("E_SEAL_FRAME_TRUNCATED");
    }
    this.#seq += 1n;
    const seqBuf = Buffer.allocUnsafe(8);
    seqBuf.writeBigUInt64LE(this.#seq, 0);

    const cipherLen = frameBody.length - 16;
    const cipher = frameBody.subarray(0, cipherLen);
    const receivedTag = frameBody.subarray(cipherLen);
    const expectedTag = createHmac("sha256", this.macKey)
      .update(seqBuf)
      .update(cipher)
      .digest()
      .subarray(0, 16);

    if (!timingSafeEqual(receivedTag, expectedTag)) {
      throw new Error("E_SEAL_AUTH");
    }

    const nonce = Buffer.alloc(12);
    seqBuf.copy(nonce, 4);
    const plain = chacha20Xor(this.encKey, 1, nonce, cipher);
    return { opcode: plain[0]!, payload: plain.subarray(1) };
  }
}

export function deriveClientSessionCiphers(
  staticProof: Buffer,
  serverNonce: Buffer,
  clientNonce: Buffer,
): { tx: StreamFrameCipher; rx: StreamFrameCipher } {
  const transportIkm = createHash("sha256")
    .update(Buffer.from("v1:transport-bind", "utf8"))
    .update(staticProof)
    .digest();
  const salt = Buffer.concat([serverNonce, clientNonce]);
  const mat = Buffer.from(
    hkdfSync("sha256", transportIkm, salt, Buffer.from("v1:session", "utf8"), 128),
  );
  transportIkm.fill(0);
  salt.fill(0);
  const c2sEnc = Buffer.from(mat.subarray(0, 32));
  const c2sMac = Buffer.from(mat.subarray(32, 64));
  const s2cEnc = Buffer.from(mat.subarray(64, 96));
  const s2cMac = Buffer.from(mat.subarray(96, 128));
  mat.fill(0);
  return {
    tx: new StreamFrameCipher(c2sEnc, c2sMac),
    rx: new StreamFrameCipher(s2cEnc, s2cMac),
  };
}

export class BinaryWriter {
  readonly #parts: Buffer[] = [];

  putU8(v: number): void {
    this.#parts.push(Buffer.from([v & 0xff]));
  }

  putU16(v: number): void {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(v & 0xffff, 0);
    this.#parts.push(b);
  }

  putU32(v: number): void {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32BE(v >>> 0, 0);
    this.#parts.push(b);
  }

  putBytes(bytes: Uint8Array): void {
    this.putU32(bytes.byteLength);
    this.#parts.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  }

  putStr(value: string): void {
    this.putBytes(Buffer.from(value, "utf8"));
  }

  putHeaders(headers: Readonly<Record<string, string>>): void {
    const entries = Object.entries(headers);
    this.putU16(entries.length);
    for (const [k, v] of entries) {
      this.putStr(k);
      this.putStr(v);
    }
  }

  finish(): Buffer {
    return Buffer.concat(this.#parts);
  }
}

export class BinaryReader {
  #pos = 0;
  constructor(private readonly buf: Buffer) {}

  getU8(): number {
    if (this.#pos + 1 > this.buf.length) throw new Error("E_SEAL_EOF");
    const v = this.buf[this.#pos]!;
    this.#pos += 1;
    return v;
  }

  getU16(): number {
    if (this.#pos + 2 > this.buf.length) throw new Error("E_SEAL_EOF");
    const v = this.buf.readUInt16BE(this.#pos);
    this.#pos += 2;
    return v;
  }

  getU32(): number {
    if (this.#pos + 4 > this.buf.length) throw new Error("E_SEAL_EOF");
    const v = this.buf.readUInt32BE(this.#pos);
    this.#pos += 4;
    return v;
  }

  getBytes(): Buffer {
    const len = this.getU32();
    if (this.#pos + len > this.buf.length) throw new Error("E_SEAL_EOF");
    const out = this.buf.subarray(this.#pos, this.#pos + len);
    this.#pos += len;
    return out;
  }

  getStr(): string {
    return this.getBytes().toString("utf8");
  }

  getHeaders(): [string, string][] {
    const count = this.getU16();
    const out: [string, string][] = [];
    for (let i = 0; i < count; i += 1) {
      out.push([this.getStr(), this.getStr()]);
    }
    return out;
  }
}
