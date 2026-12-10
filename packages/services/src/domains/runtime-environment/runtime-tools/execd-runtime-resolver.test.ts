import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EXECD_BINARY_ENV_VAR } from "@lcode/shared";
import { buildRuntimeProcessEnvPatch } from "./runtimeCommandEnv.js";
import { findExecdRuntimeBinary } from "./runtimeToolResolver.js";

test("findExecdRuntimeBinary enforces absolute path, disable switch, and server runtime root resolution", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-execd-resolver-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const binName = process.platform === "win32" ? "lcode-execd.exe" : "lcode-execd";
  const serverToolDir = join(root, "tools", "lcode-execd");
  await mkdir(serverToolDir, { recursive: true });
  const fakeBinary = join(serverToolDir, binName);
  await writeFile(fakeBinary, "stub", "utf8");
  if (process.platform !== "win32") {
    await chmod(fakeBinary, 0o755);
  }

  assert.equal(
    findExecdRuntimeBinary({
      LCODE_EXECD_DISABLED: "1",
      [EXECD_BINARY_ENV_VAR]: fakeBinary,
    }),
    null,
  );

  assert.equal(
    findExecdRuntimeBinary({
      [EXECD_BINARY_ENV_VAR]: "relative/lcode-execd",
    }),
    null,
  );

  assert.equal(
    findExecdRuntimeBinary({
      [EXECD_BINARY_ENV_VAR]: fakeBinary,
    }),
    fakeBinary,
  );

  assert.equal(
    findExecdRuntimeBinary({
      LCODE_SERVER_RUNTIME_ROOT: root,
    }),
    fakeBinary,
  );

  const patch = buildRuntimeProcessEnvPatch(
    { [EXECD_BINARY_ENV_VAR]: fakeBinary, PATH: process.env.PATH },
    null,
  );
  assert.equal(patch[EXECD_BINARY_ENV_VAR], fakeBinary);
});
