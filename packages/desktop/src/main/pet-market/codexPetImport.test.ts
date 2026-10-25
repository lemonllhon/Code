import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { join, resolve, relative, isAbsolute } from "node:path";
import { createCodexPetImport } from "./codexPetImport.js";
import { createPetLibrary } from "./petLibrary.js";

test("Codex 导入只读来源，复用本机库安装且不自动启用", async (t) => {
  const cache = await realpath(resolve("packages/desktop/node_modules/.cache"));
  const root = await mkdtemp(join(cache, "codex-import-"));
  t.after(async () => {
    const path = await realpath(root),
      child = relative(cache, path);
    assert.ok(child && !isAbsolute(child) && !child.startsWith(".."));
    await rm(path, { recursive: true, force: true });
  });
  const source = join(root, "codex", "friend");
  await mkdir(source, { recursive: true });
  const manifest = JSON.stringify({
    id: "friend",
    displayName: "Friend",
    spritesheetPath: "spritesheet.webp",
    spriteVersionNumber: 2,
  });
  const bytes = Buffer.from("RIFF0123WEBPfixture");
  await writeFile(join(source, "pet.json"), manifest);
  await writeFile(join(source, "spritesheet.webp"), bytes);
  const importer = createCodexPetImport(
    () => join(root, "codex"),
    () => ({ width: 1536, height: 2288 }),
  );
  assert.equal((await importer.list())[0]?.id, "codex:friend");
  const library = createPetLibrary(join(root, "library"), (id) => importer.asset(id));
  const imported = await library.command({ action: "install", id: "codex:friend" });
  assert.equal(imported.activeId, null);
  assert.equal(imported.items[0]?.sourceUrl, undefined);
  assert.equal(await readFile(join(source, "pet.json"), "utf8"), manifest);
  assert.deepEqual(await readFile(join(source, "spritesheet.webp")), bytes);
  await assert.rejects(importer.asset("codex:../escape"));
  await writeFile(
    join(source, "pet.json"),
    JSON.stringify({ id: "friend", displayName: "Friend", spritesheetPath: "../secret" }),
  );
  assert.equal((await importer.list()).length, 0);
  assert.deepEqual(
    await createCodexPetImport(
      () => join(root, "missing"),
      () => ({ width: 1, height: 1 }),
    ).list(),
    [],
  );
});
