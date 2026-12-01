import assert from "node:assert/strict";
import test from "node:test";
import { applyCliRuntimeEnvSanitization, prepareCliRuntimeEnv } from "./env.js";

test("prepareCliRuntimeEnv and applyCliRuntimeEnvSanitization strip Host-injected NODE_COMPILE_CACHE only", () => {
  const injected: Record<string, string | undefined> = {
    NODE_COMPILE_CACHE: "C:/Users/demo/.lcode/v2/cache/agent-compile-cache",
    LCODE_AGENT_COMPILE_CACHE_INJECTED: "1",
    KEEP_ME: "yes",
  };
  const prepared = prepareCliRuntimeEnv(injected, ["node", "lcode.cjs", "app-server"]);
  assert.equal(prepared.NODE_COMPILE_CACHE, undefined);
  assert.equal(prepared.LCODE_AGENT_COMPILE_CACHE_INJECTED, undefined);
  assert.equal(prepared.KEEP_ME, "yes");

  applyCliRuntimeEnvSanitization(injected, ["node", "lcode.cjs", "app-server"]);
  assert.equal(injected.NODE_COMPILE_CACHE, undefined);
  assert.equal(injected.LCODE_AGENT_COMPILE_CACHE_INJECTED, undefined);
  assert.equal(injected.KEEP_ME, "yes");

  // 用户自行配置的 NODE_COMPILE_CACHE（不含 Host 注入标记）应当保留。
  const userConfigured: Record<string, string | undefined> = {
    NODE_COMPILE_CACHE: "C:/custom/compile-cache",
  };
  const preparedUser = prepareCliRuntimeEnv(userConfigured, ["node", "lcode.cjs", "app-server"]);
  assert.equal(preparedUser.NODE_COMPILE_CACHE, "C:/custom/compile-cache");
  applyCliRuntimeEnvSanitization(userConfigured, ["node", "lcode.cjs", "app-server"]);
  assert.equal(userConfigured.NODE_COMPILE_CACHE, "C:/custom/compile-cache");
});
