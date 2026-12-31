import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LCODE_CUA_OFFICIAL_PLUGIN_ID, LCODE_PLUGIN_ID_ENV_KEY } from "@lcode/shared/mcp";
import {
  resetCapturedLCodeCuaBrokerCredentialsForTest,
  resetCapturedLCodeCuaOverlayBridgeEnvForTest,
  sanitizeLCodeRuntimeEnvInPlace,
  LCODE_CUA_BROKER_SOCKET_ENV_KEY,
  LCODE_CUA_NODE_REPL_HOST_ENV_KEY,
  LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY,
} from "@lcode/shared/runtime-env";
import type { RunContext } from "./types/cli-runtime-types.js";
import { runPluginHostCommand } from "./plugin-host-command.js";

const REFRESH_MARKER_ENV = "LCODE_CUA_PERMISSION_BROKER_REFRESH_MARKER";
const GENERATION_ENV = "LCODE_CUA_PERMISSION_BROKER_GENERATION";
const OUTPUT_ENV = "LCODE_PLUGIN_HOST_TEST_OUTPUT";

const bridgeEnv = {
  LCODE_CUA_OVERLAY_SOCKET: "test-overlay-pipe",
  LCODE_CUA_OVERLAY_TOKEN: "test-overlay-token",
  LCODE_CUA_NATIVE_BINARY_PATH: "test-cua-native",
};
const ENV_KEYS = [
  ...Object.keys(bridgeEnv),
  LCODE_CUA_BROKER_SOCKET_ENV_KEY,
  LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  REFRESH_MARKER_ENV,
  GENERATION_ENV,
  LCODE_CUA_NODE_REPL_HOST_ENV_KEY,
  LCODE_PLUGIN_ID_ENV_KEY,
  OUTPUT_ENV,
] as const;

test("trusted node_repl host restores the complete captured CUA tuple only for main()", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-cua-plugin-host-"));
  const outputPath = join(directory, "observed.json");
  const serverPath = join(directory, "server.mjs");
  const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  let stderr = "";
  try {
    await writeFile(
      serverPath,
      `import { writeFile } from "node:fs/promises";
export async function main() {
  const keys = ${JSON.stringify([
    ...Object.keys(bridgeEnv),
    LCODE_CUA_BROKER_SOCKET_ENV_KEY,
    LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY,
    REFRESH_MARKER_ENV,
    GENERATION_ENV,
  ])};
  await writeFile(process.env.${OUTPUT_ENV}, JSON.stringify(Object.fromEntries(keys.map((key) => [key, process.env[key]]))));
}
`,
    );
    process.env[LCODE_CUA_BROKER_SOCKET_ENV_KEY] = "\\\\.\\pipe\\lcode-cua-test";
    process.env[LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY] = "test-authority";
    process.env[REFRESH_MARKER_ENV] = "C:\\test\\refresh.marker";
    process.env[GENERATION_ENV] = "7";
    Object.assign(process.env, bridgeEnv);
    sanitizeLCodeRuntimeEnvInPlace(process.env);
    for (const key of Object.keys(bridgeEnv)) assert.equal(process.env[key], undefined);
    assert.equal(process.env[LCODE_CUA_BROKER_SOCKET_ENV_KEY], undefined);
    assert.equal(process.env[LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY], undefined);
    assert.equal(process.env[REFRESH_MARKER_ENV], undefined);

    process.env[LCODE_CUA_NODE_REPL_HOST_ENV_KEY] = "1";
    process.env[LCODE_PLUGIN_ID_ENV_KEY] = LCODE_CUA_OFFICIAL_PLUGIN_ID;
    process.env[OUTPUT_ENV] = outputPath;
    const exitCode = await runPluginHostCommand(
      {
        stderr: { write: (value: unknown) => void (stderr += String(value)) },
      } as unknown as RunContext,
      [serverPath],
    );

    assert.equal(exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(await readFile(outputPath, "utf8")), {
      ...bridgeEnv,
      [LCODE_CUA_BROKER_SOCKET_ENV_KEY]: "\\\\.\\pipe\\lcode-cua-test",
      [LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY]: "test-authority",
      [REFRESH_MARKER_ENV]: "C:\\test\\refresh.marker",
      [GENERATION_ENV]: "7",
    });
    for (const key of Object.keys(bridgeEnv)) assert.equal(process.env[key], undefined);
    assert.equal(process.env[LCODE_CUA_BROKER_SOCKET_ENV_KEY], undefined);
    assert.equal(process.env[LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY], undefined);
    assert.equal(process.env[REFRESH_MARKER_ENV], undefined);
  } finally {
    resetCapturedLCodeCuaBrokerCredentialsForTest();
    resetCapturedLCodeCuaOverlayBridgeEnvForTest();
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
