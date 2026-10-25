import assert from "node:assert/strict";
import test from "node:test";
import { createCodexPetsCatalog } from "./codexPetsCatalog.js";
import { makePetZip } from "./petPackageFixture.js";

const sprite = Buffer.from("RIFF0123WEBPfixture");
const row = {
  id: "bramble",
  displayName: "Bramble",
  ownerName: "Creator",
  description: "Hedgehog",
  tags: ["pixel"],
  kind: "animal",
  spriteVersionNumber: 2,
  spritesheetUrl: "https://codex-pets.net/assets/bramble.webp",
  downloadUrl: "/api/pets/bramble/download?v=1",
};
test("远端分页与查询保持，预览不下载 ZIP，按 id 安装并以包内元数据核验", async () => {
  const calls: string[] = [];
  let manifest = {
    id: "bramble",
    displayName: "Bramble",
    spritesheetPath: "spritesheet.webp",
    spriteVersionNumber: 2,
  };
  const catalog = createCodexPetsCatalog(
    async (url) => {
      calls.push(url);
      if (new URL(url).searchParams.has("sort"))
        return Response.json({ error: "invalid sort" }, { status: 400 });
      if (url.includes("/download"))
        return new Response(
          await makePetZip([
            { name: "pet.json", bytes: Buffer.from(JSON.stringify(manifest)) },
            { name: "spritesheet.webp", bytes: sprite },
          ]),
          { headers: { "content-type": "application/zip" } },
        );
      if (url.includes("/assets/"))
        return new Response(sprite, { headers: { "content-type": "image/webp" } });
      if (new URL(url).pathname === "/api/pets/bramble") return Response.json({ pet: row });
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json({ pets: [row], page, pageSize: 12, total: 25 });
    },
    () => ({ width: 1536, height: 2288 }),
  );
  const [a, b] = await Promise.all([
    catalog.search({ query: "Bramble", page: 2 }),
    catalog.search({ query: "Bramble", page: 2 }),
  ]);
  assert.deepEqual(a, b);
  assert.equal(calls.length, 1);
  assert.equal(a.page, 2);
  assert.equal(a.total, 25);
  assert.equal(new URL(calls[0]!).searchParams.get("q"), "Bramble");
  assert.equal(new URL(calls[0]!).searchParams.has("sort"), false);
  assert.equal(a.items[0]!.id, "codex-pets:bramble");
  const image = await catalog.preview("codex-pets:bramble");
  assert.equal(image.version, 2);
  assert.equal(
    calls.some((c) => c.includes("/download")),
    false,
  );
  assert.equal((await catalog.asset("codex-pets:bramble")).item.name, "Bramble");
  manifest = { ...manifest, id: "someone-else" };
  await assert.rejects(catalog.asset("codex-pets:bramble"), /identity|id/i);
  await assert.rejects(catalog.asset("petdex:bramble"), /source|id/i);
});
test("详情恢复、重定向与坏来源/超限/网格保护", async () => {
  const catalog = createCodexPetsCatalog(
    async (url) =>
      url.endsWith("bramble")
        ? Response.json({ pet: row })
        : new Response(sprite, { headers: { "content-type": "image/webp" } }),
    () => ({ width: 1536, height: 2288 }),
  );
  assert.equal((await catalog.preview("codex-pets:bramble")).width, 1536);
  const redirect = createCodexPetsCatalog(
    async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.invalid/pets" } }),
    () => ({ width: 1536, height: 2288 }),
  );
  await assert.rejects(redirect.search({}), /source|URL/i);
  const huge = createCodexPetsCatalog(
    async () =>
      new Response("{}", {
        headers: { "content-type": "application/json", "content-length": "9999999" },
      }),
    () => ({ width: 1536, height: 2288 }),
  );
  await assert.rejects(huge.search({}), /limit/i);
  const invalid = createCodexPetsCatalog(
    async () =>
      Response.json({
        pets: [{ ...row, spritesheetUrl: "https://evil.invalid/image.webp" }],
        page: 1,
        total: 1,
      }),
    () => ({ width: 1536, height: 2288 }),
  );
  assert.equal((await invalid.search({})).items.length, 0);
});
