import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { readRelative } from "./relative.mjs";

test("readRelative resolves sibling files when workspaceRoot is a symlink alias and blocks escaping symlinks", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-rel-symlink-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const realRoot = join(base, "real-ws");
  const linkRoot = join(base, "link-ws");
  const outside = join(base, "secret.css");
  await mkdir(realRoot, { recursive: true });
  await writeFile(join(realRoot, "a.css"), '@import "./b.css";\n');
  await writeFile(join(realRoot, "b.css"), ".x { color: red; }\n");
  await writeFile(outside, ".secret { color: black; }\n");
  await symlink(realRoot, linkRoot, process.platform === "win32" ? "junction" : "dir");
  await symlink(outside, join(realRoot, "escape.css")).catch(() => undefined);

  const hit = await readRelative(
    { uri: pathToFileURL(join(linkRoot, "a.css")).href, text: '@import "./b.css";\n' },
    { workspaceRoot: linkRoot },
    "./b.css",
  );
  assert.ok(hit);
  assert.match(hit.text, /color: red/);

  const blocked = await readRelative(
    { uri: pathToFileURL(join(linkRoot, "a.css")).href, text: "" },
    { workspaceRoot: linkRoot },
    "../secret.css",
  );
  assert.equal(blocked, undefined);
});
