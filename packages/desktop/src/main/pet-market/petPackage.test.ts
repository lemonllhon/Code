import assert from "node:assert/strict";
import test from "node:test";
import { readPetPackage } from "./petPackage.js";
import { makePetZip } from "./petPackageFixture.js";

const entries = () =>
  [
    {
      name: "pet.json",
      bytes: Buffer.from(
        '{"id":"bramble","displayName":"Bramble","spritesheetPath":"spritesheet.webp"}',
      ),
    },
    { name: "spritesheet.webp", bytes: Buffer.from("RIFF0123WEBPfixture") },
  ] as const;
test("ZIP 只读取固定两文件，拒绝重复、未知文件、越界、超限和错误 CRC", async () => {
  const payload = await readPetPackage(await makePetZip(entries()));
  assert.match(payload.manifest.toString(), /bramble/);
  assert.equal(payload.sprite.toString(), "RIFF0123WEBPfixture");
  await assert.rejects(readPetPackage(await makePetZip(entries().slice(0, 1))), /missing/i);
  await assert.rejects(
    readPetPackage(await makePetZip([...entries(), entries()[0]])),
    /duplicate/i,
  );
  await assert.rejects(
    readPetPackage(
      await makePetZip([...entries(), { name: "run.js", bytes: Buffer.from("ignored") }]),
    ),
    /entry|file/i,
  );
  await assert.rejects(
    readPetPackage(
      await makePetZip([{ name: "nested/pet.json", bytes: entries()[0].bytes }, entries()[1]]),
    ),
    /entry|path/i,
  );
  await assert.rejects(
    readPetPackage(
      await makePetZip([{ name: "pet.json", bytes: Buffer.alloc(65537) }, entries()[1]]),
    ),
    /limit/i,
  );
  const corrupted = await makePetZip(entries());
  const central = corrupted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  corrupted.writeUInt32LE((corrupted.readUInt32LE(central + 16) ^ 255) >>> 0, central + 16);
  await assert.rejects(readPetPackage(corrupted), /checksum|CRC/i);
});
