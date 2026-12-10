import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { IBroadcastService } from "@lcode/services";
import { createLCodeStore } from "./index.js";
import { migrateStoredCommonMcpToLCodeAgent } from "@/features/settings/plugins-mcp/store/mcpStoreMigration.js";

function storageFixture(t: TestContext, values: Map<string, string>) {
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const fixtures = {
    localStorage,
    window: { localStorage },
    document: {
      documentElement: {
        classList: { toggle() {} },
        style: { removeProperty() {} },
      },
    },
  };
  for (const [key, value] of Object.entries(fixtures)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
}

test("Renderer 只读取 LCode 的主题和语言偏好", (t) => {
  const values = new Map([
    ["zcode-theme", "zai-light"],
    ["zcode-locale", "en-US"],
  ]);
  storageFixture(t, values);
  const broadcast = {
    send: async () => {},
    acquireClaim: async () => ({ status: "unavailable" }),
    commitClaim: async () => {},
    releaseClaim: async () => {},
    tryClaim: async () => false,
    onMessage: () => ({ dispose() {} }),
  } satisfies IBroadcastService;
  const readPreferences = () => {
    const { theme, locale } = createLCodeStore(broadcast).getState();
    return { theme, locale };
  };

  assert.deepEqual(readPreferences(), { theme: "zai-dark", locale: "zh-CN" });
  values.set("lcode-theme", "light");
  values.set("lcode-locale", "en-US");
  assert.deepEqual(readPreferences(), { theme: "zai-light", locale: "en-US" });
  assert.equal(values.get("zcode-theme"), "zai-light");
  assert.equal(values.get("zcode-locale"), "en-US");
});

test("MCP 存储升级从 LCode 键读取并只清理 LCode 数据", async (t) => {
  const payload = JSON.stringify({ mcp: { mcpServers: { fixture: { command: "fixture" } } } });
  const values = new Map([["zcode-mcp-config", payload]]);
  storageFixture(t, values);
  const saved: string[] = [];
  const platform = {
    async migrateLegacyCommonMcp() {
      assert.fail("自动存储升级不能触发手动导入");
    },
    async loadMcpFromUserDirectory() {
      return { servers: [] };
    },
    async saveMcpToUserDirectory({ name }: { name: string }) {
      saved.push(name);
      return { success: true };
    },
  };

  await migrateStoredCommonMcpToLCodeAgent(platform, []);
  assert.deepEqual(saved, []);
  values.set("lcode-mcp-config", payload);
  await migrateStoredCommonMcpToLCodeAgent(platform, []);
  assert.deepEqual(saved, ["fixture"]);
  assert.deepEqual([...values], [["zcode-mcp-config", payload]]);
});
