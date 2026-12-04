import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("selecting a reviewed provider does not initialize unrelated vendor modules", async () => {
  const names = [
    "AntigravityBridgePlugin",
    "agyCandidates",
    // 托管安装复用真实平台模块的公开路径函数；夹具也须保留此静态导出。
    "ownAgyPath",
    "homeIdOfAuth",
    "homeOf",
    "inAccount",
    "storedEmail",
    "readStoredIdentity",
    "ClinePlugin",
    "CommandCodePlugin",
    "CursorAuthPlugin",
    "DevinAuthPlugin",
    "DuMatePlugin",
    // 新 adapter 的导出需可链接；未选中模块的顶层 throw 仍保留，不降低惰性初始化检查。
    "handleChatCompletions",
    "MODELS",
    "planName",
    "startOAuthLogin",
    "refreshSession",
    "createSessionStore",
    "readQuickCredentials",
    "sessionFromBlob",
    "FactoryAuthPlugin",
    "GrokAuthPlugin",
    "KiroAuthPlugin",
    "MiniMaxCodeAuthPlugin",
    "MiniMaxCodeGlobalAuthPlugin",
    "MimoAuthPlugin",
    "QoderAuthPlugin",
    "QoderCNAuthPlugin",
    "QoderTeamAuthPlugin",
    "authorizeChina",
    "TraeCNAuthPlugin",
    "TraeGlobalAuthPlugin",
    "WorkBuddyAuthPlugin",
    "WorkBuddyAIAuthPlugin",
    "ZCodeAuthPlugin",
    "ZedAuthPlugin",
    "ZenFreePlugin",
  ];
  const result = await build({
    entryPoints: [fileURLToPath(new URL("./catalog.mjs", import.meta.url))],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    plugins: [
      {
        name: "vendor-initialization-boundary",
        setup(builder) {
          builder.onLoad({ filter: /mcp-server\.mjs\.source/ }, () => ({
            loader: "text",
            contents: "fixture MCP script",
          }));
          builder.onLoad({ filter: /\.json\.source$/ }, () => ({ loader: "json", contents: "{}" }));
          builder.onLoad({ filter: /\.mjs\.source$/ }, ({ path }) => ({
            loader: "js",
            contents:
              (/[\\/](qoder|zcode)[\\/]/.test(path)
                ? ""
                : 'throw new Error("Unselected vendor initialized");') +
              'const factory = async () => ({auth:{methods:[{label:"fixture-selected"}]}});' +
              names.map((name) => `export const ${name} = factory;`).join("\n") +
              'export const _internal = {ownSignIn:()=>({site:"zai"})};',
          }));
        },
      },
    ],
  });
  const module = { exports: {} };
  Function("module", "exports", result.outputFiles[0].text)(module, module.exports);
  const catalog = module.exports;
  assert.equal((await catalog.plugins.qoder({})).auth.methods[0].label, "fixture-selected");
  assert.throws(
    () => catalog.assertGrantChannel("zai", { type: "api", metadata: { site: "bigmodel" } }),
    /matching channel/,
  );
});
