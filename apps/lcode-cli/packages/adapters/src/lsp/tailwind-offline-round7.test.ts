import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

test("Audit-6.6.32 #07 & #08: Tailwind content globs/negations filter accurately and multi-app breakpoint conflicts keep media conditions", async (t) => {
  const servers = await bundledServers(process.env);
  const runTailwindCase = async (
    files: Record<string, string>,
    panelPath: string,
    token: string,
  ) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-tw-audit32-"));
    const manager = createLspManager(servers);
    t.after(async () => {
      await manager.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    for (const [file, text] of Object.entries(files)) {
      const abs = join(root, file);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, text);
    }
    const row = files[panelPath]!.split("\n")[1]!;
    const q = (operation: "hover" | "goToDefinition") =>
      manager.query({
        workspaceRoot: root,
        filePath: panelPath,
        operation,
        position: { line: 1, character: row.indexOf(token) },
        query: "tailwind",
      });
    return { hover: await q("hover"), def: await q("goToDefinition") };
  };

  const orderPanel = "packages/common/src/orders/Panel.vue";
  const makeGlobFiles = (content: string[]) => ({
    "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
    "package.json": JSON.stringify({ name: "mono", private: true }),
    "packages/common/package.json": JSON.stringify({ name: "@mono/common" }),
    [orderPanel]: '<template>\n  <div class="top-float" />\n</template>\n',
    "packages/shop/package.json": JSON.stringify({
      name: "@mono/shop",
      dependencies: { "@mono/common": "workspace:*" },
    }),
    "packages/shop/tailwind.config.ts": `export default { content: ${JSON.stringify(content)}, theme: { extend: { inset: { float: "3rem" } } } };`,
  });

  // 07-a：递归包含 ../common/src/**/*.vue -> 命中
  const included = await runTailwindCase(
    makeGlobFiles(["../common/src/**/*.vue"]),
    orderPanel,
    "top-float",
  );
  assert.match(included.hover.hover?.text ?? "", /top:\s*3rem;/);
  assert.deepEqual(
    included.def.locations?.map((l) => l.file_path),
    ["packages/shop/tailwind.config.ts"],
  );

  // 07-b：仅直接子文件 ../common/src/*.vue -> 不命中 orders/Panel.vue
  const shallow = await runTailwindCase(
    makeGlobFiles(["../common/src/*.vue"]),
    orderPanel,
    "top-float",
  );
  assert.equal(shallow.hover.hover, null, JSON.stringify(shallow.hover));
  assert.deepEqual(shallow.def.locations, []);

  // 07-c：文件名限制 ../common/src/**/Admin*.vue -> 不命中 Panel.vue
  const adminOnly = await runTailwindCase(
    makeGlobFiles(["../common/src/**/Admin*.vue"]),
    orderPanel,
    "top-float",
  );
  assert.equal(adminOnly.hover.hover, null, JSON.stringify(adminOnly.hover));
  assert.deepEqual(adminOnly.def.locations, []);

  // 07-d：包含后排除 !../common/src/orders/** -> 不命中 orders/Panel.vue
  const excluded = await runTailwindCase(
    makeGlobFiles(["../common/src/**/*.vue", "!../common/src/orders/**"]),
    orderPanel,
    "top-float",
  );
  assert.equal(excluded.hover.hover, null, JSON.stringify(excluded.hover));
  assert.deepEqual(excluded.def.locations, []);

  // 08：多应用共享 top-float = 3rem 但 kiosk 断点分别为 800px / 1200px，必须保留两条媒体条件与两份来源，且不受目录名顺序影响
  const makeBreakpointConflict = (firstDir: string) => ({
    "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
    "package.json": JSON.stringify({ name: "mono", private: true }),
    "packages/common/package.json": JSON.stringify({ name: "@mono/common" }),
    "packages/common/src/Panel.vue":
      '<template>\n  <div class="kiosk:top-float kiosk:block" />\n</template>\n',
    [`packages/${firstDir}/package.json`]: JSON.stringify({
      name: `@mono/${firstDir}`,
      dependencies: { "@mono/common": "workspace:*" },
    }),
    [`packages/${firstDir}/tailwind.config.ts`]:
      'export default { content: ["../common/src/**/*.vue"], theme: { extend: { inset: { float: "3rem" }, screens: { kiosk: "800px" } } } };',
    "packages/shop/package.json": JSON.stringify({
      name: "@mono/shop",
      dependencies: { "@mono/common": "workspace:*" },
    }),
    "packages/shop/tailwind.config.ts":
      'export default { content: ["../common/src/**/*.vue"], theme: { extend: { inset: { float: "3rem" }, screens: { kiosk: "1200px" } } } };',
  });
  const bpA = await runTailwindCase(
    makeBreakpointConflict("admin"),
    "packages/common/src/Panel.vue",
    "kiosk:top-float",
  );
  const bpZ = await runTailwindCase(
    makeBreakpointConflict("zadmin"),
    "packages/common/src/Panel.vue",
    "kiosk:top-float",
  );
  for (const res of [bpA, bpZ]) {
    const text = res.hover.hover?.text ?? "";
    assert.match(text, /@media \(min-width: 1200px\) \{ top: 3rem; \}/, text);
    assert.match(text, /@media \(min-width: 800px\) \{ top: 3rem; \}/, text);
    assert.ok(
      text.indexOf("1200px") < text.indexOf("800px"),
      `deterministic order independent of dir name: ${text}`,
    );
    const files = new Set(res.def.locations?.map((l) => l.file_path));
    assert.equal(files.size, 2, JSON.stringify(res.def.locations));
  }
});
