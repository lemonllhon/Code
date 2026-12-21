import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { bundledServers } from "./discovery.js";
import { createLspManager } from "./index.js";

interface QueryCtx {
  hover: (candidate: string) => Promise<{ hover?: { text?: string } | null }>;
  def: (candidate: string) => Promise<{
    locations?: Array<{ file_path: string; range?: { start: { line: number } } | null }>;
  }>;
}

async function withWorkspace(
  t: { after: (fn: () => void | Promise<void>) => void; skip: (msg: string) => void },
  label: string,
  files: Record<string, string>,
  pagePath: string,
): Promise<QueryCtx | void> {
  const server = (await bundledServers(process.env)).find((s) => s.id === "tailwind");
  if (!server) return t.skip("bundled tailwind server unavailable");
  const root = await mkdtemp(join(tmpdir(), "lcode-tw-634-" + label + "-"));
  const manager = createLspManager([server]);
  t.after(async () => {
    await manager.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (const [file, text] of Object.entries(files)) {
    const abs = join(root, file);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, text);
  }
  const row = files[pagePath]!.split("\n")[1]!;
  const query = (operation: "hover" | "goToDefinition", candidate: string) =>
    manager.query({
      workspaceRoot: root,
      filePath: pagePath,
      operation,
      position: { line: 1, character: row.indexOf(candidate) },
      query: "tailwind",
    });
  return {
    hover: (candidate) => query("hover", candidate),
    def: (candidate) => query("goToDefinition", candidate),
  };
}

const sizePage = '\n<div class="size-card w-card"></div>\n';

test(
  "6.6.34 P2 #1: size-card uses size then spacing scale, never width",
  { timeout: 60_000 },
  async (t) => {
    const css = (extra: string) =>
      '@import "tailwindcss";\n@theme inline {\n  --width-card: 18rem;\n  --spacing-card: 3rem;\n' +
      extra +
      "}\n";
    const spacingCtx = await withWorkspace(
      t,
      "size-spacing",
      { "style.css": css(""), "page.html": sizePage },
      "page.html",
    );
    if (!spacingCtx) return;
    const spacing = (await spacingCtx.hover("size-card")).hover?.text ?? "";
    assert.match(spacing, /width:\s*3rem;/);
    assert.match(spacing, /height:\s*3rem;/);
    assert.doesNotMatch(spacing, /18rem/);
    assert.ok(
      (await spacingCtx.def("size-card")).locations?.some((l) => l.file_path === "style.css"),
    );
    assert.match((await spacingCtx.hover("w-card")).hover?.text ?? "", /width:\s*18rem;/);
    assert.equal((await spacingCtx.def("size-card")).locations?.[0]?.range?.start.line, 4);
    assert.equal((await spacingCtx.def("w-card")).locations?.[0]?.range?.start.line, 3);

    const dedicatedCtx = await withWorkspace(
      t,
      "size-dedicated",
      { "style.css": css("  --size-card: 4rem;\n"), "page.html": sizePage },
      "page.html",
    );
    if (!dedicatedCtx) return;
    const dedicated = (await dedicatedCtx.hover("size-card")).hover?.text ?? "";
    assert.match(dedicated, /width:\s*4rem;/);
    assert.match(dedicated, /height:\s*4rem;/);
    assert.equal((await dedicatedCtx.def("size-card")).locations?.[0]?.range?.start.line, 5);
  },
);

test(
  "6.6.34 P2 #2: @theme color reset removes old and default colors but keeps later declarations",
  { timeout: 60_000 },
  async (t) => {
    const css = (reset: boolean) =>
      '@import "tailwindcss";\n@theme {\n  --color-retired: #123456;\n' +
      (reset ? "  --color-*: initial;\n" : "") +
      "  --color-brand: #456789;\n}\n";
    const html = '\n<div class="bg-retired bg-brand bg-red-500 text-sm bg-cover"></div>\n';
    const resetCtx = await withWorkspace(
      t,
      "color-reset",
      { "style.css": css(true), "page.html": html },
      "page.html",
    );
    if (!resetCtx) return;
    assert.equal((await resetCtx.hover("bg-retired")).hover, null);
    assert.deepEqual((await resetCtx.def("bg-retired")).locations, []);
    assert.equal((await resetCtx.hover("bg-red-500")).hover, null);
    assert.match((await resetCtx.hover("bg-brand")).hover?.text ?? "", /#456789/i);
    assert.match((await resetCtx.hover("text-sm")).hover?.text ?? "", /font-size:/);
    assert.match((await resetCtx.hover("bg-cover")).hover?.text ?? "", /background-size:/);

    const plainCtx = await withWorkspace(
      t,
      "color-plain",
      { "style.css": css(false), "page.html": html },
      "page.html",
    );
    if (!plainCtx) return;
    assert.match((await plainCtx.hover("bg-retired")).hover?.text ?? "", /#123456/i);
    assert.ok((await plainCtx.hover("bg-red-500")).hover?.text);
  },
);

test(
  "6.6.34 P2 #3: fontSize tuple emits font-size and line-height declarations",
  { timeout: 60_000 },
  async (t) => {
    const config = (value: string) =>
      'export default { theme: { extend: { fontSize: { "report-caption": ' + value + " } } } };";
    const html = '\n<div class="text-report-caption"></div>\n';
    const variants = [
      ["tuple", '["0.75rem", "1rem"]'],
      ["object", '["0.75rem", { lineHeight: "1rem" }]'],
    ] as const;
    for (const [label, value] of variants) {
      const ctx = await withWorkspace(
        t,
        "fontsize-" + label,
        { "tailwind.config.ts": config(value), "page.html": html },
        "page.html",
      );
      if (!ctx) return;
      const text = (await ctx.hover("text-report-caption")).hover?.text ?? "";
      assert.match(text, /font-size:\s*0\.75rem;/);
      assert.match(text, /line-height:\s*var\(--tw-leading,\s*1rem\)/);
      assert.doesNotMatch(text, /0\.75rem,\s*1rem/);
      assert.ok(
        (await ctx.def("text-report-caption")).locations?.some(
          (l) => l.file_path === "tailwind.config.ts",
        ),
      );
    }
  },
);

const panel = "packages/common/src/orders/Panel.vue";
const workspaceBase: Record<string, string> = {
  "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n",
  "package.json": JSON.stringify({ name: "mono", private: true }),
  "packages/common/package.json": JSON.stringify({ name: "@mono/common" }),
  [panel]: '<template>\n  <div class="top-float" />\n</template>\n',
  "packages/shop/package.json": JSON.stringify({
    name: "@mono/shop",
    dependencies: { "@mono/common": "workspace:*" },
  }),
};

test(
  "6.6.34 P2 #4: extglob @(Card|Panel) includes and excludes consistently",
  { timeout: 60_000 },
  async (t) => {
    const make = (content: string[]) => ({
      ...workspaceBase,
      "packages/shop/tailwind.config.ts":
        "export default { content: " +
        JSON.stringify(content) +
        ', theme: { extend: { inset: { float: "3rem" } } } };',
    });
    const includedCtx = await withWorkspace(
      t,
      "glob-include",
      make(["../common/src/**/@(Card|Panel).vue"]),
      panel,
    );
    if (!includedCtx) return;
    assert.match((await includedCtx.hover("top-float")).hover?.text ?? "", /top:\s*3rem;/);
    assert.ok(
      (await includedCtx.def("top-float")).locations?.some(
        (l) => l.file_path === "packages/shop/tailwind.config.ts",
      ),
    );

    const excludedCtx = await withWorkspace(
      t,
      "glob-exclude",
      make(["../common/src/**/*.vue", "!../common/src/**/@(Card|Panel).vue"]),
      panel,
    );
    if (!excludedCtx) return;
    assert.equal((await excludedCtx.hover("top-float")).hover, null);
    assert.deepEqual((await excludedCtx.def("top-float")).locations, []);
    const nested = await withWorkspace(
      t,
      "glob-nested",
      make(["../common/src/**/@(Admin|{Card,Panel}).vue"]),
      panel,
    );
    if (!nested) return;
    assert.match((await nested.hover("top-float")).hover?.text ?? "", /top:\s*3rem;/);
  },
);

test(
  "6.6.34 P2 #5: nearest config with excluding content must not override sibling app",
  { timeout: 60_000 },
  async (t) => {
    const ctx = await withWorkspace(
      t,
      "local-exclusion",
      {
        ...workspaceBase,
        "packages/common/tailwind.config.ts":
          'export default { content: ["./src/**/*.vue", "!./src/orders/**"], theme: { extend: { inset: { float: "3rem" } } } };',
        "packages/shop/tailwind.config.ts":
          'export default { content: ["../common/src/**/*.vue"], theme: { extend: { inset: { float: "9rem" } } } };',
      },
      panel,
    );
    if (!ctx) return;
    assert.match((await ctx.hover("top-float")).hover?.text ?? "", /top:\s*9rem;/);
    assert.deepEqual(
      (await ctx.def("top-float")).locations?.map((l) => l.file_path),
      ["packages/shop/tailwind.config.ts"],
    );
  },
);

test(
  "6.6.34 P2 #6: breakpoint and utility from different apps must not be combined",
  { timeout: 60_000 },
  async (t) => {
    const shared = "packages/common/src/Panel.vue";
    const ctx = await withWorkspace(
      t,
      "cross-app",
      {
        ...workspaceBase,
        [shared]:
          '<template>\n  <div class="top-float kiosk:block kiosk:top-float" />\n</template>\n',
        "packages/a/package.json": JSON.stringify({
          name: "@mono/a",
          dependencies: { "@mono/common": "workspace:*" },
        }),
        "packages/a/tailwind.config.ts":
          'export default { content: ["../common/src/**/*.vue"], theme: { extend: { screens: { kiosk: "800px" } } } };',
        "packages/shop/tailwind.config.ts":
          'export default { content: ["../common/src/**/*.vue"], theme: { extend: { inset: { float: "3rem" } } } };',
      },
      shared,
    );
    if (!ctx) return;
    const combined = await ctx.hover("kiosk:top-float");
    assert.equal(combined.hover, null, JSON.stringify(combined));
    assert.deepEqual((await ctx.def("kiosk:top-float")).locations, []);
    assert.match((await ctx.hover("kiosk:block")).hover?.text ?? "", /min-width:\s*800px/);
    assert.match((await ctx.hover("top-float")).hover?.text ?? "", /top:\s*3rem;/);
  },
);

test("6.6.34 only matching app supplies definition and line-height for shared utilities", async (t) => {
  const config = (line: string, screen = "") =>
    'export default { content: ["../common/src/**/*.vue"], theme: { extend: { ' +
    'inset: { float: "3rem" }, fontSize: { caption: ["0.75rem", "' +
    line +
    '"] }, ' +
    screen +
    " } } };";
  const ctx = await withWorkspace(
    t,
    "common-source",
    {
      ...workspaceBase,
      [panel]: '<template>\n  <div class="kiosk:top-float text-caption" />\n</template>\n',
      "packages/a/package.json": '{"name":"@mono/a"}',
      "packages/a/tailwind.config.ts": config("1rem"),
      "packages/shop/tailwind.config.ts": config("2rem", 'screens: { kiosk: "800px" }'),
    },
    panel,
  );
  if (!ctx) return;
  assert.match((await ctx.hover("kiosk:top-float")).hover?.text ?? "", /min-width:\s*800px/);
  assert.deepEqual(
    new Set((await ctx.def("kiosk:top-float")).locations?.map((l) => l.file_path)),
    new Set(["packages/shop/tailwind.config.ts"]),
  );
  const font = (await ctx.hover("text-caption")).hover?.text ?? "";
  assert.match(font, /--tw-leading, 1rem/);
  assert.match(font, /--tw-leading, 2rem/);
});
