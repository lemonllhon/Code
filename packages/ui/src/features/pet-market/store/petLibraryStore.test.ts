import assert from "node:assert/strict";
import test from "node:test";
import type { IPlatformService, PetLibrary } from "@lcode/shared";
import { createPetLibraryStore } from "./petLibraryStore.js";

const empty: PetLibrary = { items: [], activeId: null };
test("同 renderer 多入口只订阅一次，晚到快照不能覆盖更新结果", async () => {
  const store = createPetLibraryStore();
  let subscriptions = 0;
  let disposal = 0;
  let complete: ((value: PetLibrary) => void) | undefined;
  const initial = new Promise<PetLibrary>((resolve) => {
    complete = resolve;
  });
  let first = true;
  const platform = {
    onPetLibraryChanged: () => {
      subscriptions++;
      return () => disposal++;
    },
    petLibraryCommand: () => {
      if (first) {
        first = false;
        return initial;
      }
      return Promise.resolve(empty);
    },
  } as unknown as IPlatformService;
  const a = store.getState().attach(platform);
  const b = store.getState().attach(platform);
  assert.equal(subscriptions, 1);
  await store.getState().refresh();
  complete?.({
    items: [
      {
        id: "petdex:old",
        name: "Old",
        author: "A",
        kind: "creature",
        sourceUrl: "https://petdex.dev/pets/old",
        version: 1,
        width: 128,
        height: 144,
        installedAt: "2026-10-24T00:00:00.000Z",
      },
    ],
    activeId: "petdex:old",
  });
  await initial;
  assert.deepEqual(store.getState().library, empty);
  assert.equal(store.getState().error, false);
  a();
  assert.equal(disposal, 0);
  b();
  assert.equal(disposal, 1);
});
test("操作失败保留最后可信选择，可重新读取；不向不存在的平台提交", async () => {
  const store = createPetLibraryStore();
  const platform = {
    petLibraryCommand: async (command: { action: string }) => {
      if (command.action !== "list") throw Error("disk full");
      return empty;
    },
  } as unknown as IPlatformService;
  assert.equal(await store.getState().execute({ action: "select", id: null }), false);
  const dispose = store.getState().attach(platform);
  await store.getState().refresh();
  assert.equal(await store.getState().execute({ action: "select", id: null }), false);
  assert.deepEqual(store.getState().library, empty);
  assert.equal(store.getState().busy, false);
  assert.equal(store.getState().error, true);
  await store.getState().refresh();
  assert.equal(store.getState().error, false);
  dispose();
});
