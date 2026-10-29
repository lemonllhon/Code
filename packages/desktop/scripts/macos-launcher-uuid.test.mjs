import assert from "node:assert/strict";
import test from "node:test";
import { makeLauncher, makeUniversal } from "./macos-identity-fixtures.mjs";
import { prepareMacLauncher, verifyMacLauncher } from "./macos-launcher-uuid.mjs";

const production = { appId: "dev.lcode.app", bundleId: "dev.lcode.app" };
const preview = { appId: "dev.lcode.app.preview", bundleId: "dev.lcode.app.preview" };
const options = { requireAdhoc: true };

test("正式/Preview 和各启动器角色具有独立 UUID，原生代码变化会更新 UUID", () => {
  const input = makeLauncher();
  const identities = [
    production,
    preview,
    { ...production, bundleId: `${production.appId}.helper` },
  ];
  const outputs = identities.map((identity) => prepareMacLauncher(input, identity));
  const uuids = outputs.map((b) => b.subarray(192, 208).toString("hex"));
  assert.equal(new Set(uuids).size, 3);
  assert.notEqual(uuids[0], input.subarray(192, 208).toString("hex"));
  const changed = Buffer.from(input);
  changed[256] ^= 1;
  assert.notDeepEqual(
    prepareMacLauncher(changed, production).subarray(192, 208),
    outputs[0].subarray(192, 208),
  );
  assert.deepEqual(input, makeLauncher(), "preparation mutated its caller's input");
});

test("重复准备、签名区域变化保持 UUID；只改 LC_UUID 的 16 字节", () => {
  const input = makeLauncher();
  const prepared = prepareMacLauncher(input, production);
  assert.deepEqual(prepareMacLauncher(prepared, production), prepared);
  const restored = Buffer.from(prepared);
  input.copy(restored, 192, 192, 208);
  assert.deepEqual(restored, input);
  const resigned = Buffer.from(prepared);
  resigned[700] ^= 1;
  resigned.writeUInt32LE(128, 220);
  assert.deepEqual(
    prepareMacLauncher(resigned, production).subarray(192, 208),
    prepared.subarray(192, 208),
  );
});

test("thin x64/arm64 与两种字节序、32/64 位 fat 表均逐 slice 派生和验证", () => {
  for (const wide of [false, true])
    for (const littleEndian of [false, true]) {
      const input = makeUniversal(
        [
          makeLauncher({ cpu: 0x1000007, identifier: production.bundleId }),
          makeLauncher({ identifier: production.bundleId }),
        ],
        { wide, littleEndian },
      );
      const prepared = prepareMacLauncher(input, production);
      const records = verifyMacLauncher(prepared, production, options);
      assert.equal(records.length, 2);
      assert.notEqual(records[0].uuid, records[1].uuid);
      assert.deepEqual(prepareMacLauncher(prepared, production), prepared);
    }
});

test("产物拒绝原版 UUID、错误签名标识、缺失签名与证书签名冒充 ad-hoc", () => {
  assert.throws(
    () => verifyMacLauncher(makeLauncher({ identifier: production.bundleId }), production, options),
    /UUID/u,
  );
  assert.throws(
    () => verifyMacLauncher(prepareMacLauncher(makeLauncher(), production), production, options),
    /Identifier/u,
  );
  const certificate = prepareMacLauncher(
    makeLauncher({ identifier: production.bundleId, adhoc: false }),
    production,
  );
  assert.throws(() => verifyMacLauncher(certificate, production, options), /ad-hoc/u);
  assert.doesNotThrow(() => verifyMacLauncher(certificate, production, { requireAdhoc: false }));
  const noSignature = prepareMacLauncher(
    makeLauncher({ identifier: production.bundleId }),
    production,
  );
  noSignature.writeUInt32LE(0, 220);
  assert.throws(() => verifyMacLauncher(noSignature, production, options), /signature/u);
});

test("合法签名对齐填充不改变 UUID，损坏的签名索引和 Identifier 边界被拒绝", () => {
  const input = prepareMacLauncher(makeLauncher({ identifier: production.bundleId }), production);
  input.writeUInt32LE(input.readUInt32LE(220) + 16, 220);
  assert.doesNotThrow(() => verifyMacLauncher(input, production));
  for (const mutate of [
    (b) => b.writeUInt32BE(0, 512),
    (b) => b.writeUInt32BE(0xffffffff, 516),
    (b) => b.writeUInt32BE(0xffffffff, 520),
    (b) => b.writeUInt32BE(0xffffffff, 528),
    (b) => b.writeUInt32BE(0xffffffff, 536),
    (b) => b.writeUInt32BE(0xffffffff, 552),
    (b) => b.writeUInt32BE(1, 524),
  ]) {
    const corrupted = Buffer.from(input);
    mutate(corrupted);
    assert.throws(() => verifyMacLauncher(corrupted, production), /signature|Identifier/u);
  }
});

test("损坏的 Mach-O、缺失/重复 UUID 和越界 section 全部拒绝", () => {
  for (const mutate of [
    (b) => b.writeUInt32LE(0, 0),
    (b) => b.writeUInt32LE(4096, 20),
    (b) => b.writeUInt32LE(4, 16),
    (b) => b.writeUInt32LE(0x2, 184),
    (b) => b.writeUInt32LE(8, 188),
    (b) => b.writeUInt32LE(4096, 152),
    (b) => b.writeBigUInt64LE(0xffffffffffffffffn, 144),
    (b) => b.writeUInt32LE(0, 96),
  ]) {
    const input = makeLauncher();
    mutate(input);
    assert.throws(() => prepareMacLauncher(input, production), /Mach-O|UUID|section|command/u);
  }
  assert.throws(() => prepareMacLauncher(Buffer.alloc(12), production), /Mach-O/u);
  const duplicate = makeLauncher();
  duplicate.writeUInt32LE(0x1b, 208);
  duplicate.writeUInt32LE(24, 212);
  duplicate.writeUInt32LE(200, 20);
  assert.throws(() => prepareMacLauncher(duplicate, production), /duplicate.*UUID/u);
});

test("fat 容器拒绝重复 CPU、越界和重叠 slice", () => {
  const arm = makeLauncher();
  const x64 = makeLauncher({ cpu: 0x1000007 });
  assert.throws(() => prepareMacLauncher(makeUniversal([arm, arm]), production), /duplicate.*CPU/u);
  for (const mutate of [
    (b) => b.writeUInt32BE(0xfffffff0, 16),
    (b) => b.writeUInt32BE(128, 36),
    (b) => b.writeUInt32BE(16, 16),
    (b) => b.writeUInt32BE(0x100000c, 8),
  ]) {
    const input = makeUniversal([x64, arm]);
    mutate(input);
    assert.throws(() => prepareMacLauncher(input, production), /Mach-O|slice|CPU/u);
  }
});
