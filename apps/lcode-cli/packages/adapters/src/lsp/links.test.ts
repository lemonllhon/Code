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

test("link:vue and link:react parse multi-line AST imports, aliases, dual scripts, UTF-16 offsets and cache invalidation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "links-ast-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const query = (q: string) => queryLinks(q, root, new AbortController().signal, 0);

  // Hoppscotch Assistant.vue 风格：多行具名/type 导入 + 双 script 块 + 注释/字符串噪声 + CRLF + Emoji/中文
  const assistantPath = join(root, "Assistant.vue");
  const assistantText = [
    "<template><div>🚀 中文前缀 𠮷</div></template>",
    '<script lang="ts">',
    "// import { filterSkills } from './commented'",
    "const text = \"import { skillQueryIn } from './string-only'\";",
    "import {",
    "  legacyExport as aliasedLocal,",
    "} from './legacy'",
    "</script>",
    '<script lang="ts" setup>',
    "import {",
    "  filterSkills,",
    "  skillQueryIn,",
    "  type ChatSkill,",
    '} from "~/helpers/aichat/skills"',
    'import type { OnlyType } from "./types"',
    'import DefaultComp from "./DefaultComp.vue"',
    'const loadLazy = () => import(\r\n  "./LazyModal.vue"\r\n)',
    "</script>",
  ].join("\r\n");
  await writeFile(assistantPath, assistantText);

  for (const [symbol, expectedLine, expectedChar] of [
    ["filterSkills", 11, 3],
    ["skillQueryIn", 12, 3],
    ["ChatSkill", 13, 8],
    ["OnlyType", 15, 15],
    ["DefaultComp", 16, 8],
    ["legacyExport", 6, 3],
    ["aliasedLocal", 6, 19],
  ] as const) {
    const res = await query("link:vue:" + symbol);
    assert.equal(res.status, "partial", symbol);
    assert.equal(res.locations?.length, 1, `${symbol}: ${JSON.stringify(res.locations)}`);
    assert.equal(res.locations?.[0]?.file_path, "Assistant.vue");
    assert.equal(res.locations?.[0]?.range?.start.line, expectedLine, symbol);
    assert.equal(res.locations?.[0]?.range?.start.character, expectedChar, symbol);
  }
  assert.equal((await query("link:vue:LazyModal")).locations?.length, 1);

  // 注释和普通字符串中的 import 不得误命中
  await writeFile(
    join(root, "Noise.vue"),
    [
      '<script setup lang="ts">',
      '// import { ghostToken } from "./fake"',
      '/* import { ghostToken } from "./fake" */',
      'const sample = `import { ghostToken } from "./fake"`;',
      "</script>",
    ].join("\n"),
  );
  assert.deepEqual((await query("link:vue:ghostToken")).locations, []);

  // Emoji + 中文同行精确 UTF-16 坐标
  await writeFile(
    join(root, "Emoji.vue"),
    '<script setup lang="ts">/* 𠮷中文 */ import {\n  emojiTarget,\n} from "./e"</script>',
  );
  const emojiHit = await query("link:vue:emojiTarget");
  assert.equal(emojiHit.locations?.length, 1);
  assert.equal(emojiHit.locations?.[0]?.range?.start.line, 2);
  assert.equal(emojiHit.locations?.[0]?.range?.start.character, 3);

  // 格式不变性：单行导入与多行导入必须命中完全一致的符号集合
  const singleDir = join(root, "single");
  const multiDir = join(root, "multi");
  await Promise.all([mkdir(singleDir), mkdir(multiDir)]);
  await writeFile(
    join(singleDir, "Comp.tsx"),
    'import { alphaSym, type BetaSym, gammaSym as localGamma } from "./mod"\n',
  );
  await writeFile(
    join(multiDir, "Comp.tsx"),
    [
      "import {",
      "  alphaSym,",
      "  type BetaSym,",
      "  gammaSym as localGamma,",
      '} from "./mod"',
    ].join("\n"),
  );
  for (const sym of ["alphaSym", "BetaSym", "gammaSym", "localGamma"]) {
    const a = await queryLinks("link:react:" + sym, singleDir, new AbortController().signal, 0);
    const b = await queryLinks("link:react:" + sym, multiDir, new AbortController().signal, 0);
    assert.equal(a.locations?.length, 1, `single ${sym}`);
    assert.equal(b.locations?.length, 1, `multi ${sym}`);
  }

  // 文件内容变更后，AST 导入索引缓存必须立即失效
  await writeFile(
    assistantPath,
    '<script setup lang="ts">\nimport {\n  freshSkill,\n} from "~/helpers/aichat/skills"\n</script>\n',
  );
  assert.deepEqual((await query("link:vue:filterSkills")).locations, []);
  assert.equal((await query("link:vue:freshSkill")).locations?.length, 1);
});
