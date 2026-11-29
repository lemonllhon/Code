import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createLogger, loadConfigFromFile } from "vite";

test("desktop Vite configuration loads through bundle and native without starting a build", async (t) => {
  const originalEnv = process.env.LCODE_ENV;
  process.env.LCODE_ENV = "production";
  t.after(() => {
    if (originalEnv === undefined) delete process.env.LCODE_ENV;
    else process.env.LCODE_ENV = originalEnv;
  });
  const root = resolve(import.meta.dirname, "..");
  const results = [];
  for (const loader of ["bundle", "native"]) {
    const warnings = [];
    const logger = { ...createLogger("silent"), warn: (message) => warnings.push(message) };
    // 只加载和求值配置，不调用 resolveConfig/createServer/build，不执行任何插件构建钩子。
    const loaded = await loadConfigFromFile(
      { command: "build", mode: "production" },
      resolve(root, "vite.config.ts"),
      root,
      "silent",
      logger,
      loader,
    );
    assert.ok(loaded);
    assert.equal(
      warnings.some((message) => /Your Vite config uses features/.test(message)),
      false,
      warnings.join("\n"),
    );
    const config = loaded.config;
    assert.equal(config.resolve.alias["@"], resolve(root, "../ui/src"));
    assert.equal(config.build.rollupOptions.input.index, resolve(root, "src/renderer/index.html"));
    assert.equal(config.define.__LCODE_ENV__, '"production"');
    const security = config.plugins.find((plugin) => plugin.name === "lcode-desktop-renderer-csp");
    assert.equal(security?.apply, "build");
    const [meta] = security.transformIndexHtml.handler();
    assert.equal(meta.injectTo, "head-prepend");
    assert.equal(meta.attrs["http-equiv"], "Content-Security-Policy");
    const scriptPolicy = meta.attrs.content
      .split("; ")
      .find((rule) => rule.startsWith("script-src "));
    assert.equal(scriptPolicy, "script-src 'self' 'wasm-unsafe-eval'");
    assert.match(meta.attrs.content, /object-src 'none'/);
    results.push({
      root: config.root,
      base: config.base,
      alias: config.resolve.alias,
      input: config.build.rollupOptions.input,
      define: config.define,
      plugins: config.plugins.flat().map((plugin) => plugin.name),
    });
  }
  assert.deepEqual(results[0], results[1]);
});
