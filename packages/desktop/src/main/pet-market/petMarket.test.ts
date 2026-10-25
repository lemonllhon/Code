import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, realpath, rename, symlink, unlink } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createPetLibrary } from "./petLibrary.js";

const image = {
  bytes: new Uint8Array([137, 80, 78, 71]),
  mime: "image/png" as const,
  width: 128,
  height: 144,
  version: 1 as const,
};
const pet = {
  id: "petdex:mochi",
  name: "Mochi",
  author: "Aoi",
  kind: "creature",
  sourceUrl: "https://petdex.dev/pets/mochi",
  version: 1 as const,
};

test("本机库安装不切换；串行选择、重启离线恢复、移除活动项，图片不可越界", async (t) => {
  const cache = resolve(import.meta.dirname, "../../../node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(join(cache, "pet-market-"));
  t.after(async () => {
    const target = await realpath(directory);
    const child = relative(await realpath(cache), target);
    assert.ok(child && !isAbsolute(child) && !child.startsWith(".."));
    await rm(target, { recursive: true, force: true });
  });
  const load = async () => ({ item: pet, image });
  const library = createPetLibrary(directory, load);
  assert.deepEqual(await library.command({ action: "list" }), { items: [], activeId: null });
  await library.command({ action: "install", id: pet.id });
  assert.equal((await library.command({ action: "list" })).activeId, null);
  const [selected, removed] = await Promise.all([
    library.command({ action: "select", id: pet.id }),
    library.command({ action: "remove", id: pet.id }),
  ]);
  assert.equal(selected.activeId, pet.id);
  assert.equal(removed.activeId, null);
  await library.command({ action: "install", id: pet.id });
  await library.command({ action: "select", id: pet.id });
  const restored = createPetLibrary(directory, async () => {
    throw Error("offline");
  });
  assert.equal((await restored.command({ action: "list" })).activeId, pet.id);
  assert.deepEqual((await restored.image(pet.id)).bytes, image.bytes);
  assert.throws(() => restored.command({ action: "select", id: "../../escape" }));
  const failing = createPetLibrary(directory, async () => {
    throw Error("download failed");
  });
  await assert.rejects(failing.command({ action: "install", id: "petdex:other" }));
  assert.equal(
    JSON.parse(await readFile(join(directory, "library.json"), "utf8")).activeId,
    pet.id,
  );
  const assets = join(directory, "assets");
  const original = join(directory, "saved-assets");
  await rename(assets, original);
  await symlink(original, assets, process.platform === "win32" ? "junction" : "dir");
  try {
    await assert.rejects(restored.image(pet.id), /directory/);
    await assert.rejects(restored.command({ action: "select", id: pet.id }), /directory/);
  } finally {
    await unlink(assets);
    await rename(original, assets);
  }
});
