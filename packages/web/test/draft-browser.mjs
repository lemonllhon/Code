import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./fixtures/mobile-pairing-browser.mjs";

let fixture;

async function buildFixture() {
  const { build, preview } = await import("vite");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), "lcode-draft-browser-"));
  let server;
  try {
    const config = {
      root,
      logLevel: "error",
      publicDir: false,
      build: {
        outDir,
        sourcemap: false,
        reportCompressedSize: false,
        rollupOptions: {
          input: ["conversation-send", "worktree-ui"].map((name) =>
            join(root, "test", "fixtures", name + ".html"),
          ),
        },
      },
    };
    // 直接加载开发模块时，HTML 返回 200 仍可能因子模块连接超时而留下空白页。
    await build(config);
    server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0 } });
    return { port: server.httpServer.address().port, close };
  } catch (error) {
    await close();
    throw error;
  }
  async function close() {
    try {
      await server?.close();
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }
}

after(async () => {
  if (fixture) await (await fixture).close();
});

export async function startDraftBrowser(t) {
  const { port } = await (fixture ??= buildFixture());
  const browser = await launchBrowser();
  t.after(() => browser.close());
  return { browser, port };
}
