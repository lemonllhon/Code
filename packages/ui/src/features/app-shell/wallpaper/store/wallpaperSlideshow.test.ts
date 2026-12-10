import assert from "node:assert/strict";
import test from "node:test";
import { createWallpaperStore } from "./wallpaperStore.js";
import { getSelectedWallpaperImage, normalizeWallpaperRecord } from "./wallpaperStorage.js";

const image = (name: string) => new Blob([name], { type: "image/png" });

test("legacy image migrates only in the read projection and invalid slideshow preferences normalize", () => {
  const blob = image("legacy");
  const record = normalizeWallpaperRecord({
    source: "custom",
    image: blob,
    marketId: "abc123",
    slideshow: { enabled: "true", intervalSeconds: -1 },
  });
  assert.equal(record.images[0]?.blob, blob);
  assert.equal(record.images[0]?.marketId, "abc123");
  assert.equal("image" in record, false);
  assert.equal("marketId" in record, false);
  assert.deepEqual(record.slideshow, { enabled: false, intervalSeconds: 300 });
});

test("duplicate online images reuse bytes; failed batch decoding or storage preserves the entire collection", async () => {
  let failSave = false;
  const store = createWallpaperStore(
    {
      read: async () => undefined,
      write: async () => {
        if (failSave) throw Error("quota");
      },
    },
    async (blob) => {
      if ((await blob.text()) === "bad") throw Error("decode");
    },
  );
  await store.getState().importImage(image("one"), "abc123");
  const before = store.getState().record;
  await store.getState().importImage(async () => assert.fail("重复 marketId 不能下载"), "abc123");
  assert.equal(store.getState().record.images.length, 1);
  assert.equal(store.getState().record.images[0]?.blob, before.images[0]?.blob);
  const accepted = store.getState().record;
  assert.equal(
    await store.getState().importImages([{ image: image("good") }, { image: image("bad") }]),
    false,
  );
  assert.equal(store.getState().record, accepted);
  failSave = true;
  assert.equal(
    await store.getState().importImages([{ image: image("two") }, { image: image("three") }]),
    false,
  );
  assert.equal(store.getState().record, accepted);
});

test("empty custom mode can be selected before importing; a batch commits atomically and restores", async () => {
  let saved: unknown;
  let writes = 0;
  const storage = {
    read: async () => saved,
    write: async (record: unknown) => {
      saved = record;
      writes++;
    },
  };
  const store = createWallpaperStore(storage, async () => {});
  assert.equal(await store.getState().select("custom"), true);
  assert.equal(store.getState().record.images.length, 0);
  assert.equal(
    await store.getState().importImages([
      { image: image("one"), name: "one.png" },
      { image: image("two"), name: "two.png" },
    ]),
    true,
  );
  assert.equal(writes, 2);
  assert.equal(store.getState().record.images.length, 2);
  assert.equal(getSelectedWallpaperImage(store.getState().record)?.name, "one.png");
  const restored = createWallpaperStore(storage, async () => {});
  await restored.getState().initialize();
  assert.deepEqual(restored.getState().record, store.getState().record);
  const before = store.getState().record;
  assert.equal(
    await store
      .getState()
      .importImages([
        { image: image("good") },
        { image: new Blob(["bad"], { type: "image/svg+xml" }) },
      ]),
    false,
  );
  assert.equal(store.getState().record, before);
  assert.equal(writes, 2);
});

test("slideshow advances only the current epoch, never persists ticks and stops for stale/busy/non-custom state", async () => {
  let writes = 0;
  const store = createWallpaperStore(
    {
      read: async () => undefined,
      write: async () => {
        writes++;
      },
    },
    async () => {},
  );
  await store.getState().importImages([{ image: image("one") }, { image: image("two") }]);
  const [first, second] = store.getState().record.images;
  assert.equal(
    store.getState().advanceSlideshow(first!.id, store.getState().playbackRevision),
    false,
  );
  await store.getState().updateSlideshow({ enabled: true, intervalSeconds: 5 });
  const committed = writes;
  const epoch = store.getState().playbackRevision;
  assert.equal(store.getState().advanceSlideshow(first!.id, epoch), true);
  assert.equal(store.getState().currentImageId, second!.id);
  assert.equal(store.getState().advanceSlideshow(first!.id, epoch), false);
  assert.equal(store.getState().record.selectedImageId, first!.id);
  assert.equal(writes, committed);
  await store.getState().updateAppearance({ blur: 5 });
  assert.equal(store.getState().currentImageId, second!.id);
  await store.getState().selectImage(first!.id);
  assert.equal(store.getState().currentImageId, first!.id);
  assert.equal(
    store.getState().advanceSlideshow(first!.id, epoch),
    false,
    "即使重新选中同一图片，旧代次也不能推进",
  );
  await store.getState().select("none");
  assert.equal(
    store.getState().advanceSlideshow(first!.id, store.getState().playbackRevision),
    false,
  );
  for (const intervalSeconds of [0, 4, 86401, 5.5, NaN])
    assert.equal(await store.getState().updateSlideshow({ intervalSeconds }), false);
});

test("deletion preserves siblings, removes the selected image and keeps empty custom mode", async () => {
  const store = createWallpaperStore(
    { read: async () => undefined, write: async () => {} },
    async () => {},
  );
  await store
    .getState()
    .importImages([{ image: image("one") }, { image: image("two") }, { image: image("three") }]);
  const [first, second, third] = store.getState().record.images;
  await store.getState().removeImage(third!.id);
  assert.equal(store.getState().currentImageId, first!.id);
  await store.getState().removeImage(first!.id);
  assert.equal(store.getState().currentImageId, second!.id);
  await store.getState().removeImage(second!.id);
  assert.equal(store.getState().record.source, "custom");
  assert.equal(store.getState().record.images.length, 0);
});
