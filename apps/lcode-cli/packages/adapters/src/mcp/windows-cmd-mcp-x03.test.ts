import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { buildProjectMcpStdioEnv } from "./project-environment.js";

const execFileAsync = promisify(execFile);

test("X03 buildProjectMcpStdioEnv preserves COMSPEC and PATHEXT on win32 even with base: empty and spawns .cmd", async () => {
  const env = buildProjectMcpStdioEnv(
    {
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      PathExt: ".COM;.EXE;.BAT;.CMD",
      SECRET_PARENT: "do-not-leak",
    },
    { base: "empty", set: { CUSTOM_FLAG: "1" } },
    "win32",
    { PATH: "C:\\Windows\\System32" },
  );

  assert.equal(env.COMSPEC, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(env.PATHEXT, ".COM;.EXE;.BAT;.CMD");
  assert.equal(env.CUSTOM_FLAG, "1");
  assert.equal(env.SECRET_PARENT, undefined);

  if (process.platform === "win32") {
    const dir = await mkdtemp(join(tmpdir(), "lcode-x03-cmd-mcp-"));
    try {
      const cmdPath = join(dir, "echo-mcp.cmd");
      await writeFile(cmdPath, "@echo off\r\necho MCP_CMD_OK:%CUSTOM_FLAG%\r\n", "utf8");
      const { stdout } = await execFileAsync(env.COMSPEC!, ["/d", "/c", cmdPath], {
        env: env as NodeJS.ProcessEnv,
        windowsHide: true,
      });
      assert.match(stdout, /MCP_CMD_OK:1/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
