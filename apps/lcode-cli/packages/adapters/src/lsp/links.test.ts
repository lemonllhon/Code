import assert from "node:assert/strict";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { queryLinks } from "./links.js";

test("link queries constrain domain, key, scope and page", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "links-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "root");
  await mkdir(root);
  await writeFile(join(parent, "outside.go"), 'os.Getenv("PORT")');
  await symlink(parent, join(root, "outside"), "junction");
  const fixtures = [
    ["vue", "Card", "App.vue", '<script setup>import Card from "./Card.vue"</script>'],
    ["react", "Button", "main.tsx", 'import {Other, Button} from "./ui"'],
    ["style", "box", "App.css", ".box{} .box-lg{}"],
    ["mapper", "list", "queries.xml", '<mapper><select id="list"/></mapper>'],
    ["spring", "app.port", "Main.java", '@Value("${app.port}")'],
    ["go", "PORT", "main.go", 'os.Getenv("PORT")'],
    ["cargo", "serde-json", "main.rs", "use serde_json::Value;"],
    ["http", "/api", "app.ts", 'cache.get("/api"); fetch("/api")'],
  ] as const;
  const query = (q: string, offset = 0) =>
    queryLinks(q, root, new AbortController().signal, offset);
  for (const [domain, key, file, text] of fixtures) {
    await writeFile(join(root, file), text);
    const result = await query("link:" + domain + ":" + key);
    assert.equal(result.status, "partial");
    assert.deepEqual(
      result.locations?.map((x) => x.file_path),
      [file],
      domain,
    );
    assert.equal(result.locations?.[0]?.kind, "link." + domain);
  }
  await writeFile(join(root, "cfg.yaml"), "PORT: 80");
  assert.deepEqual(
    (await query("link:go:PORT", 1)).locations?.map((x) => x.file_path),
    ["main.go"],
  );
  await writeFile(join(root, "app.yml"), "app:\n  port: 80\nother:\n  port: 88");
  const spring = await query("link:spring:app.port");
  assert.equal(spring.locations?.length, 2);
  assert.equal(spring.locations?.find((l) => l.file_path === "app.yml")?.range?.start.line, 2);
  await assert.rejects(query("link:nope:key"));
  await assert.rejects(query("link:go:"));
  assert.deepEqual((await query("link:go:POR")).locations, []);
});
