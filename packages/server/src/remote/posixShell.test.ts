import assert from "node:assert/strict";
import test from "node:test";
import { pickRemoteRuntimeEnv } from "./connect.js";
import {
  buildPosixShellArgs,
  buildPosixShellExecCommand,
  quotePosixShellArg,
  resolvePosixHomePath,
} from "./posixShell.js";

test("bootstrap shell is explicit non-login POSIX and preserves opaque command source", () => {
  const command = "v=$(printf %s \"$HOME\");\nprintf %s '中文 $not_expanded'";
  assert.deepEqual(buildPosixShellArgs(command), ["/bin/sh", "-c", command]);
  assert.equal(buildPosixShellExecCommand(command), `/bin/sh -c ${quotePosixShellArg(command)}`);
});

test("remote startup environment excludes local Shell and HOME overrides", () => {
  assert.deepEqual(
    pickRemoteRuntimeEnv({
      LCODE_ENV: "test",
      SHELL: "C:/Local Shell/pwsh.exe",
      HOME: "C:/Local Home",
      integratedTerminalShell: "C:/Local Shell/custom.exe",
    }),
    { LCODE_ENV: "test" },
  );
});

test("root and ordinary HOME paths are validated without hardcoding user directories", () => {
  for (const home of ["/root", "/home/user space ' 中文", "/custom/home/"]) {
    assert.equal(resolvePosixHomePath("~", home), home);
    assert.equal(resolvePosixHomePath("~/data", home), `${home.replace(/\/$/u, "")}/data`);
  }
  for (const home of ["", "~", "relative", '"/root"', "/root\nprofile output", "/home/\0user"]) {
    assert.throws(() => resolvePosixHomePath("~/data", home), /absolute POSIX path/);
  }
});
