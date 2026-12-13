import { createHash, createHmac, hkdfSync } from "node:crypto";

// 过渡插件 Lemon Codex 构建期与宿主握手共用的确定性代数种子组件。
// 宿主侧拆分为多步位运算派生 32 字节静态耦合证明，Rust 侧由随机化指令集微型 VM 吸收该证明派生主密钥（无布尔 CHECK_FN 分支）。
export const SEAL_DOMAIN_WORDS = Object.freeze([
  0x6a09e667f3bcc908n,
  0xbb67ae8584caa73bn,
  0x3c6ef372fe94f82bn,
  0xa54ff53a5f1d36f1n,
]);

const MASK64 = 0xffffffffffffffffn;

export function u64(value) {
  return BigInt(value) & MASK64;
}

export function rotl64(value, shift) {
  const s = BigInt(shift & 63);
  if (s === 0n) return value & MASK64;
  const v = value & MASK64;
  return ((v << s) | (v >> (64n - s))) & MASK64;
}

/**
 * 计算宿主静态握手耦合证明（32 字节）。
 * 与 packages/provider-node/src/provider-auth/lemon-seal/handshake.ts 保持逐位等价。
 */
export function computeStaticCoupledProof() {
  let a = SEAL_DOMAIN_WORDS[0] ^ 0x517cc1b727220a95n;
  let b = SEAL_DOMAIN_WORDS[1] ^ 0x9e3779b97f4a7c15n;
  let c = SEAL_DOMAIN_WORDS[2] ^ 0xc2b2ae3d27d4eb4fn;
  let d = SEAL_DOMAIN_WORDS[3] ^ 0x165667b19e3779f9n;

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

/**
 * RFC 7539 标准 ChaCha20 流密码（32 字节 key，32 位 counter，12 字节 nonce）。
 * 与 Rust 侧内联实现逐字节对齐，不依赖 OpenSSL EVP_chacha20 的 IV 字节序约定。
 */
export function chacha20Xor(key, counter, nonce, input) {
  if (key.length !== 32) throw new Error("ChaCha20 key must be 32 bytes");
  if (nonce.length !== 12) throw new Error("ChaCha20 nonce must be 12 bytes");

  const state = new Uint32Array(16);
  const working = new Uint32Array(16);
  const blockBytes = new Uint8Array(working.buffer);

  // "expand 32-byte k"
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

  const rol32 = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;
  const qr = (w, a, b, c, d) => {
    w[a] = (w[a] + w[b]) >>> 0;
    w[d] = rol32(w[d] ^ w[a], 16);
    w[c] = (w[c] + w[d]) >>> 0;
    w[b] = rol32(w[b] ^ w[c], 12);
    w[a] = (w[a] + w[b]) >>> 0;
    w[d] = rol32(w[d] ^ w[a], 8);
    w[c] = (w[c] + w[d]) >>> 0;
    w[b] = rol32(w[b] ^ w[c], 7);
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
      working[i] = (working[i] + state[i]) >>> 0;
    }
    const take = Math.min(64, input.length - offset);
    for (let i = 0; i < take; i += 1) {
      out[offset + i] = input[offset + i] ^ blockBytes[i];
    }
    offset += take;
    blk = (blk + 1) >>> 0;
  }

  return out;
}

export function deriveHkdf(ikm, salt, info, length) {
  return Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info, "utf8"), length));
}

export function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

export function sha256(data) {
  return createHash("sha256").update(data).digest();
}

/** 基于 HMAC-DRBG 思想的确定性字节流生成器，保证同源码构建可复现。 */
export class DeterministicStream {
  #seed;
  #counter = 0;
  #buffer = Buffer.alloc(0);
  #offset = 0;

  constructor(seedBuffer) {
    this.#seed = sha256(seedBuffer);
  }

  bytes(count) {
    const out = Buffer.allocUnsafe(count);
    let written = 0;
    while (written < count) {
      if (this.#offset >= this.#buffer.length) {
        const ctr = Buffer.allocUnsafe(4);
        ctr.writeUInt32LE(this.#counter, 0);
        this.#counter += 1;
        this.#buffer = hmacSha256(this.#seed, ctr);
        this.#offset = 0;
      }
      const avail = Math.min(count - written, this.#buffer.length - this.#offset);
      this.#buffer.copy(out, written, this.#offset, this.#offset + avail);
      this.#offset += avail;
      written += avail;
    }
    return out;
  }

  nextU32() {
    return this.bytes(4).readUInt32LE(0);
  }

  shuffle(length) {
    const arr = Array.from({ length }, (_, idx) => idx);
    for (let i = length - 1; i > 0; i -= 1) {
      const j = this.nextU32() % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

// SealVm 逻辑指令编号（构建期会被随机置换映射到物理字节码 0..15 并叠加 PC 掩码）
export const VM_LOGICAL_OPS = Object.freeze({
  ABSORB_PROOF: 0, // regs[a] ^= proof_word[b]
  MIX_ADD_ROT: 1, // regs[a] = rotl64(regs[a] + regs[b], c)
  MIX_XOR_MUL: 2, // regs[a] = (regs[a] ^ regs[b]) * ODD_CONSTS[c]
  FOLD_SPONGE: 3, // 全寄存器 ARX 轮混合
  OPAQUE_EVEN: 4, // 不透明恒偶谓词混入（无分支，消除 CHECK_FN 跳转）
  SWAP_REGS: 5, // swap(regs[a], regs[b])
  CONST_XOR: 6, // regs[a] ^= imm32_table[b]
  DECOY_MIX: 7, // decoy = rotl64(decoy ^ regs[a], b)
  ROT_ACCUM: 8, // regs[a] = rotl64(regs[a], b) + ODD_CONSTS[c]
  CROSS_FOLD: 9, // regs[a] ^= rotl64(regs[b] + regs[c], 19)
  OPAQUE_SELF: 10, // (x ^ x) 恒零代数纠缠
  DECOY_SWAP: 11, // 诱饵寄存器扰动
  HALT: 12,
  NOP_A: 13,
  NOP_B: 14,
  NOP_C: 15,
});

export const VM_ODD_CONSTS = Object.freeze([
  0x9e3779b97f4a7c15n,
  0xbf58476d1ce4e5b9n,
  0x94d049bb133111ebn,
  0xd6e8feb86659fd93n,
  0xa0761d6478bd642fn,
  0xe7037ed1a0b428dbn,
  0x8ebc6af09c88c6e3n,
  0x589965cc75374cc3n,
]);

/**
 * 构建期生成随机置换指令集字节码程序，并在 Node 侧模拟执行以产出 64 字节主密钥材料。
 * Rust 侧 crates/lcode-lemon-seal/src/vm.rs 执行完全相同的状态转移。
 */
export function buildAndRunSealVm(rng, initRegs, proofBytes) {
  if (proofBytes.length !== 32) throw new Error("Proof must be 32 bytes");
  const logicalToPhysical = rng.shuffle(16);
  const pcMaskSeed = rng.nextU32() & 0xff;
  const immTable = Array.from({ length: 16 }, () => {
    const lo = BigInt(rng.nextU32());
    const hi = BigInt(rng.nextU32());
    return u64((hi << 32n) | lo);
  });

  const program = [];
  const emit = (logicalOp, a = 0, b = 0, c = 0) => {
    const pc = program.length / 4;
    const phys = logicalToPhysical[logicalOp];
    const mask = (pcMaskSeed + pc * 37) & 0xff;
    program.push((phys ^ mask) & 0xff, a & 0xff, b & 0xff, c & 0xff);
  };

  // 交织吸收 4 个 64-bit 握手证明字、常量混合、不透明谓词与海绵折叠
  for (let pw = 0; pw < 4; pw += 1) {
    emit(VM_LOGICAL_OPS.ABSORB_PROOF, pw, pw, 0);
    emit(VM_LOGICAL_OPS.ABSORB_PROOF, pw + 4, pw, 1);
    emit(VM_LOGICAL_OPS.CONST_XOR, pw, pw * 3, 0);
    emit(VM_LOGICAL_OPS.DECOY_MIX, pw, 13 + pw, 0);
    emit(VM_LOGICAL_OPS.OPAQUE_EVEN, pw, (pw + 1) & 7, pw);
    emit(VM_LOGICAL_OPS.FOLD_SPONGE, 0, 0, 0);
  }

  for (let step = 0; step < 28; step += 1) {
    const r0 = rng.nextU32() & 7;
    const r1 = (r0 + 1 + (rng.nextU32() % 7)) & 7;
    const r2 = (r1 + 1 + (rng.nextU32() % 7)) & 7;
    const pick = step % 7;
    if (pick === 0) emit(VM_LOGICAL_OPS.MIX_ADD_ROT, r0, r1, 5 + (rng.nextU32() % 53));
    else if (pick === 1) emit(VM_LOGICAL_OPS.MIX_XOR_MUL, r0, r1, rng.nextU32() & 7);
    else if (pick === 2) emit(VM_LOGICAL_OPS.CROSS_FOLD, r0, r1, r2);
    else if (pick === 3) emit(VM_LOGICAL_OPS.OPAQUE_EVEN, r0, r1, rng.nextU32() & 7);
    else if (pick === 4)
      emit(VM_LOGICAL_OPS.ROT_ACCUM, r0, 7 + (rng.nextU32() % 47), rng.nextU32() & 7);
    else if (pick === 5) {
      emit(VM_LOGICAL_OPS.DECOY_SWAP, r0, r1, 0);
      emit(VM_LOGICAL_OPS.CONST_XOR, r2, rng.nextU32() & 15, 0);
    } else {
      emit(VM_LOGICAL_OPS.SWAP_REGS, r0, r1, 0);
      emit(VM_LOGICAL_OPS.OPAQUE_SELF, r2, r0, 0);
      emit(VM_LOGICAL_OPS.FOLD_SPONGE, 0, 0, 0);
    }
  }
  emit(VM_LOGICAL_OPS.FOLD_SPONGE, 0, 0, 0);
  emit(VM_LOGICAL_OPS.HALT, 0, 0, 0);

  // 参考虚拟机执行以生成与 Rust 运行时一致的 64 字节寄存器输出
  const regs = initRegs.map((v) => u64(v));
  const proofWords = [
    proofBytes.readBigUInt64LE(0),
    proofBytes.readBigUInt64LE(8),
    proofBytes.readBigUInt64LE(16),
    proofBytes.readBigUInt64LE(24),
  ];
  let decoyA = 0x243f6a8885a308d3n;
  let decoyB = 0x13198a2e03707344n;
  const physicalToLogical = Array.from({ length: 16 }, () => 0);
  for (let l = 0; l < 16; l += 1) {
    physicalToLogical[logicalToPhysical[l]] = l;
  }

  for (let pc = 0; pc * 4 < program.length; pc += 1) {
    const base = pc * 4;
    const mask = (pcMaskSeed + pc * 37) & 0xff;
    const phys = (program[base] ^ mask) & 0x0f;
    const op = physicalToLogical[phys];
    const a = program[base + 1] & 7;
    const b = program[base + 2];
    const c = program[base + 3];

    if (op === VM_LOGICAL_OPS.ABSORB_PROOF) {
      const w = proofWords[b & 3];
      regs[a] = u64(regs[a] ^ (c === 0 ? w : rotl64(w, 29)));
    } else if (op === VM_LOGICAL_OPS.MIX_ADD_ROT) {
      regs[a] = rotl64(u64(regs[a] + regs[b & 7]), c & 63 || 1);
    } else if (op === VM_LOGICAL_OPS.MIX_XOR_MUL) {
      regs[a] = u64((regs[a] ^ regs[b & 7]) * VM_ODD_CONSTS[c & 7]);
    } else if (op === VM_LOGICAL_OPS.FOLD_SPONGE) {
      for (let i = 0; i < 8; i += 1) {
        const nxt = (i + 1) & 7;
        const opp = (i + 4) & 7;
        regs[i] = u64(regs[i] + rotl64(regs[nxt], 13 + i));
        regs[opp] = rotl64(regs[opp] ^ regs[i], 7 + i * 3);
      }
    } else if (op === VM_LOGICAL_OPS.OPAQUE_EVEN) {
      // x * (x + 1) 在模 2^64 下恒为偶数，最低位恒为 0；代数纠缠不产生条件分支
      const x = u64(regs[b & 7] ^ decoyA);
      const parity = u64(x * u64(x + 1n)) & 1n;
      regs[a] = u64(regs[a] ^ u64(parity * VM_ODD_CONSTS[c & 7]));
    } else if (op === VM_LOGICAL_OPS.SWAP_REGS) {
      const rb = b & 7;
      const tmp = regs[a];
      regs[a] = regs[rb];
      regs[rb] = tmp;
    } else if (op === VM_LOGICAL_OPS.CONST_XOR) {
      regs[a] = u64(regs[a] ^ immTable[b & 15]);
    } else if (op === VM_LOGICAL_OPS.DECOY_MIX) {
      decoyA = rotl64(decoyA ^ regs[a], b & 63 || 7);
    } else if (op === VM_LOGICAL_OPS.ROT_ACCUM) {
      regs[a] = u64(rotl64(regs[a], b & 63 || 3) + VM_ODD_CONSTS[c & 7]);
    } else if (op === VM_LOGICAL_OPS.CROSS_FOLD) {
      regs[a] = u64(regs[a] ^ rotl64(u64(regs[b & 7] + regs[c & 7]), 19));
    } else if (op === VM_LOGICAL_OPS.OPAQUE_SELF) {
      const z = regs[b & 7] ^ decoyB ^ (regs[b & 7] ^ decoyB);
      regs[a] = u64(regs[a] + z);
    } else if (op === VM_LOGICAL_OPS.DECOY_SWAP) {
      const t = u64(decoyA + regs[a]);
      decoyA = u64(decoyB ^ regs[b & 7]);
      decoyB = t;
    } else if (op === VM_LOGICAL_OPS.HALT) {
      break;
    }
  }

  const master = Buffer.alloc(64);
  for (let i = 0; i < 8; i += 1) {
    master.writeBigUInt64LE(regs[i], i * 8);
  }

  return {
    bytecode: Buffer.from(program),
    physicalToLogical,
    pcMaskSeed,
    immTable,
    initRegs,
    master,
  };
}
