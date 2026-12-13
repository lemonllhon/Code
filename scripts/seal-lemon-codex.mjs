#!/usr/bin/env node

import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
import { createWorkerCoordinatorEntrySource } from "./lemon-seal-coordinator-entry.mjs";
import {
  DeterministicStream,
  SEAL_DOMAIN_WORDS,
  buildAndRunSealVm,
  chacha20Xor,
  computeStaticCoupledProof,
  deriveHkdf,
  sha256,
  u64,
} from "./lemon-seal-crypto.mjs";
import {
  FORBIDDEN_COORDINATOR_MARKERS,
  RPC_OP_MAP,
  SERVICES_LIST,
  VIRTUAL_LEMON_ORIGIN,
  createVirtualizedConstantsModule,
  transformAeonClientSource,
  transformIndexSource,
  transformTranslatorSource,
} from "./lemon-seal-transform.mjs";

export { FORBIDDEN_COORDINATOR_MARKERS, VIRTUAL_LEMON_ORIGIN };

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lemonRoot = resolve(repoRoot, "packages/provider-node/bundled-oauth/lemon-codex");

function formatRustBytes(buf) {
  const parts = [];
  for (let i = 0; i < buf.length; i += 16) {
    const slice = buf.subarray(i, Math.min(i + 16, buf.length));
    parts.push("  " + Array.from(slice, (b) => `0x${b.toString(16).padStart(2, "0")}`).join(", "));
  }
  return `[\n${parts.join(",\n")}\n]`;
}

function formatRustU64Array(values) {
  return `[\n${values.map((v) => `  0x${u64(v).toString(16).padStart(16, "0")}u64`).join(",\n")}\n]`;
}

export async function generateLemonSealVaultRust() {
  const constantsUrl = pathToFileURL(resolve(lemonRoot, "lib/constants.mjs")).href;
  const realConstants = await import(constantsUrl);

  const sourceFiles = [
    "index.mjs",
    "lib/constants.mjs",
    "lib/aeon-client.mjs",
    "lib/translator.mjs",
  ];
  const rawConcat = Buffer.concat(
    await Promise.all(sourceFiles.map((f) => readFile(resolve(lemonRoot, f)))),
  );
  const sourceDigest = sha256(rawConcat);
  const rng = new DeterministicStream(
    Buffer.concat([Buffer.from("lcode-lemon-seal-v1", "utf8"), sourceDigest]),
  );

  const bundled = await build({
    stdin: {
      contents: createWorkerCoordinatorEntrySource(),
      resolveDir: lemonRoot,
      sourcefile: "coordinator-entry.mjs",
      loader: "js",
    },
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    write: false,
    minify: true,
    keepNames: false,
    legalComments: "none",
    plugins: [
      {
        name: "lemon-deconstantize",
        setup(api) {
          api.onLoad({ filter: /[/\\]constants\.mjs$/ }, () => ({
            contents: createVirtualizedConstantsModule(),
            loader: "js",
            resolveDir: resolve(lemonRoot, "lib"),
          }));
          api.onLoad({ filter: /[/\\]index\.mjs$/ }, async (args) => ({
            contents: transformIndexSource(await readFile(args.path, "utf8")),
            loader: "js",
            resolveDir: dirname(args.path),
          }));
          api.onLoad({ filter: /[/\\]aeon-client\.mjs$/ }, async (args) => ({
            contents: transformAeonClientSource(await readFile(args.path, "utf8")),
            loader: "js",
            resolveDir: dirname(args.path),
          }));
          api.onLoad({ filter: /[/\\]translator\.mjs$/ }, async (args) => ({
            contents: transformTranslatorSource(await readFile(args.path, "utf8")),
            loader: "js",
            resolveDir: dirname(args.path),
          }));
        },
      },
    ],
  });

  const coordinatorJs = bundled.outputFiles[0].text;
  for (const forbidden of FORBIDDEN_COORDINATOR_MARKERS) {
    if (coordinatorJs.toLowerCase().includes(forbidden.toLowerCase())) {
      throw new Error(
        `[seal-lemon-codex] Forbidden protocol marker leaked into coordinator JS: ${forbidden}`,
      );
    }
  }

  const initRegs = Array.from({ length: 8 }, (_, idx) => {
    const lo = BigInt(rng.nextU32());
    const hi = BigInt(rng.nextU32());
    return u64(((hi << 32n) | lo) ^ SEAL_DOMAIN_WORDS[idx & 3]);
  });
  const staticProof = computeStaticCoupledProof();
  const vm = buildAndRunSealVm(rng, initRegs, staticProof);
  const expectedBind = sha256(
    Buffer.concat([Buffer.from("v1:transport-bind", "utf8"), staticProof]),
  );
  const transportMask = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) {
    transportMask[i] = vm.master[i] ^ expectedBind[i];
  }

  const vaultSalt = rng.bytes(32);
  const vaultAKey = deriveHkdf(vm.master, vaultSalt, "v1:vault-a", 32);
  const vaultBKey = deriveHkdf(vm.master, vaultSalt, "v1:vault-b", 32);

  const vaultARecord = {
    origins: [VIRTUAL_LEMON_ORIGIN, realConstants.ASB_BASE_URL],
    urls: {
      "seal://u/1": realConstants.ASB_GRPC_URL,
      "seal://u/2": realConstants.CHATGPT_CODEX_IMAGES_GEN_URL,
      "seal://u/3": realConstants.CHATGPT_CODEX_IMAGES_EDIT_URL,
    },
    rpcs: Object.fromEntries(
      RPC_OP_MAP.map(([key, token]) => [token, realConstants.RPC_METHODS[key]]),
    ),
    services: [...SERVICES_LIST],
    headers: {
      skuName: "X-OpenAI-Product-Sku",
      skuValue: realConstants.CODEX_PRODUCT_SKU,
      origName: "originator",
      origValue: realConstants.CODEX_ORIGINATOR,
      uaName: "User-Agent",
      uaValue: realConstants.CODEX_USER_AGENT,
      acctName: "ChatGPT-Account-Id",
      fedName: "X-OpenAI-Fedramp",
    },
    boot: {
      pid: realConstants.PROVIDER_ID,
      pname: realConstants.PROVIDER_NAME,
      dprefix: realConstants.DISPLAY_PREFIX,
      defaultModelId: realConstants.DEFAULT_MODELS[0].id,
      defaultImageId: realConstants.DEFAULT_IMAGE_MODEL_ID,
      models: realConstants.DEFAULT_MODELS,
      imageModels: realConstants.DEFAULT_IMAGE_MODELS,
      imageAliases: realConstants.IMAGE_MODEL_ALIASES,
      builtinTools: [...realConstants.CLOUD_BUILTIN_TOOL_NAMES],
      builtinNs: [...realConstants.CLOUD_BUILTIN_NAMESPACES],
    },
  };
  const vaultADeflated = deflateRawSync(Buffer.from(JSON.stringify(vaultARecord), "utf8"), {
    level: 9,
  });
  const vaultANonce = rng.bytes(12);
  const vaultACipher = chacha20Xor(vaultAKey, 1, vaultANonce, vaultADeflated);

  const coordinatorDeflated = deflateRawSync(Buffer.from(coordinatorJs, "utf8"), { level: 9 });
  const realShardCount = 64;
  const decoyShardCount = 16;
  const totalSlots = realShardCount + decoyShardCount;

  const baseShardSize = Math.floor(coordinatorDeflated.length / realShardCount);
  const extraBytes = coordinatorDeflated.length % realShardCount;
  const realPlainShards = [];
  let cursor = 0;
  for (let i = 0; i < realShardCount; i += 1) {
    const len = baseShardSize + (i < extraBytes ? 1 : 0);
    realPlainShards.push(coordinatorDeflated.subarray(cursor, cursor + len));
    cursor += len;
  }

  const slotOrder = rng.shuffle(totalSlots);
  const logicalToSlot = slotOrder.slice(0, realShardCount);
  const decoySlots = new Set(slotOrder.slice(realShardCount));

  const physicalShards = Array.from({ length: totalSlots }, () => Buffer.alloc(0));
  const shardNonces = Array.from({ length: totalSlots }, () => Buffer.alloc(0));
  const logicalIndexForSlot = new Int16Array(totalSlots).fill(-1);
  for (let logical = 0; logical < realShardCount; logical += 1) {
    logicalIndexForSlot[logicalToSlot[logical]] = logical;
  }

  for (let slot = 0; slot < totalSlots; slot += 1) {
    const nonce = rng.bytes(12);
    shardNonces[slot] = nonce;
    if (decoySlots.has(slot)) {
      const decoyLen = Math.max(32, baseShardSize + ((rng.nextU32() % 33) - 16));
      physicalShards[slot] = rng.bytes(decoyLen);
    } else {
      const logical = logicalIndexForSlot[slot];
      const shardKey = deriveHkdf(vaultBKey, nonce, `v1:shard:${logical}:${slot}`, 32);
      physicalShards[slot] = chacha20Xor(
        shardKey,
        (logical + 1) >>> 0,
        nonce,
        realPlainShards[logical],
      );
    }
  }

  const slotMapPlain = Buffer.from(Uint8Array.from(logicalToSlot));
  const slotMapNonce = rng.bytes(12);
  const slotMapCipher = chacha20Xor(vaultBKey, 0x77, slotMapNonce, slotMapPlain);

  const shardOffsets = [0];
  for (const shard of physicalShards) {
    shardOffsets.push(shardOffsets[shardOffsets.length - 1] + shard.length);
  }
  const shardPool = Buffer.concat(physicalShards);
  const noncesPool = Buffer.concat(shardNonces);

  const rustCode = `// @generated by scripts/seal-lemon-codex.mjs — DO NOT EDIT.
pub const VM_PC_MASK_SEED: u8 = 0x${vm.pcMaskSeed.toString(16).padStart(2, "0")};
pub const VM_PHYS_TO_LOGICAL: [u8; 16] = [${vm.physicalToLogical.join(", ")}];
pub const VM_INIT_REGS: [u64; 8] = ${formatRustU64Array(vm.initRegs)};
pub const VM_IMM_TABLE: [u64; 16] = ${formatRustU64Array(vm.immTable)};
pub const VM_BYTECODE: [u8; ${vm.bytecode.length}] = ${formatRustBytes(vm.bytecode)};

pub const VAULT_SALT: [u8; 32] = ${formatRustBytes(vaultSalt)};
pub const TRANSPORT_MASK: [u8; 32] = ${formatRustBytes(transportMask)};
pub const VAULT_A_NONCE: [u8; 12] = ${formatRustBytes(vaultANonce)};
pub const VAULT_A_CIPHER: [u8; ${vaultACipher.length}] = ${formatRustBytes(vaultACipher)};

pub const REAL_SHARD_COUNT: usize = ${realShardCount};
pub const TOTAL_SHARD_SLOTS: usize = ${totalSlots};
pub const SLOT_MAP_NONCE: [u8; 12] = ${formatRustBytes(slotMapNonce)};
pub const SLOT_MAP_CIPHER: [u8; ${slotMapCipher.length}] = ${formatRustBytes(slotMapCipher)};
pub const SHARD_NONCES: [u8; ${noncesPool.length}] = ${formatRustBytes(noncesPool)};
pub const SHARD_OFFSETS: [usize; ${shardOffsets.length}] = [${shardOffsets.join(", ")}];
pub const SHARD_POOL: [u8; ${shardPool.length}] = ${formatRustBytes(shardPool)};
`;

  return {
    rustCode,
    coordinatorBytes: Buffer.byteLength(coordinatorJs, "utf8"),
    shardPoolBytes: shardPool.length,
    vaultABytes: vaultACipher.length,
  };
}

async function main() {
  let outPath = resolve(repoRoot, "crates/lcode-lemon-seal/target/generated/vault.rs");
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--out" && args[i + 1]) {
      outPath = resolve(args[i + 1]);
      i += 1;
    }
  }
  const result = await generateLemonSealVaultRust();
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, result.rustCode, "utf8");
  process.stdout.write(
    `[seal-lemon-codex] sealed vault -> ${outPath} (vaultA=${result.vaultABytes}B, shards=${result.shardPoolBytes}B)\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
