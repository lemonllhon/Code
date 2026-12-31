import assert from "node:assert/strict";
import test from "node:test";
import { cuaTurnGate } from "../../mcp/cua-takeover.js";
import type { ToolExecutionContext } from "../types.js";
import { assertManagedCuaInput } from "./bash-cua-input.js";

const owner = {
  sessionId: "this",
  turnId: "turn",
  workingDirectory: "C:/work",
  workspaceIdentity: "local",
};
const raw = "[Example]::keybd_event(0x12,0,0,[UIntPtr]::Zero)";
const context = {
  ...owner,
  workspaceRoot: owner.workingDirectory,
  abortSignal: new AbortController().signal,
} as ToolExecutionContext;

test("desktop input remains managed after finishing a Computer Use cell", async () => {
  const command = 'powershell.exe -NoProfile -Command "' + raw + '"';
  await assertManagedCuaInput(command, context);
  cuaTurnGate.finish(owner, cuaTurnGate.signalFor(owner));
  await assert.rejects(assertManagedCuaInput(command, context), /pressKey/);
  await assert.rejects(
    assertManagedCuaInput(
      "cat > click.ps1 <<'END'\n[Example]::mouse_event(2,0,0,0,0)\nEND\npwsh -File click.ps1",
      context,
    ),
    /pressKey/,
  );
  for (const change of [
    { turnId: "next" },
    { workspaceIdentity: "other" },
    { sessionId: "other" },
    { remoteSessionId: "other" },
    { clientMode: "web-remote-replayable" as const },
    { runtimeScope: "subagent" as const },
  ]) {
    await assertManagedCuaInput(command, { ...context, ...change });
  }
  for (const allowed of [
    "rg 'keybd_event'",
    "pwsh -Command Get-Date",
    "pwsh -Command '[Example]::keybd_event(18,0,2,0)'",
    "pwsh -Command '[Example]::mouse_event(4,0,0,0,0)'",
  ]) {
    await assertManagedCuaInput(allowed, context);
  }
});
test("explicit local script file checks are bounded and scoped", async () => {
  const ctx = { ...context, turnId: "files" };
  cuaTurnGate.finish(ctx as typeof owner, cuaTurnGate.signalFor(ctx as typeof owner));
  let reads = 0;
  const local = {
    ...ctx,
    fileSystemPort: {
      stat: async () => ({ kind: "file", sizeBytes: 250 }),
      readTextFile: async ({ path }: { path: string }) => {
        reads++;
        return { content: path.includes("unsafe") ? raw : "Get-Date" };
      },
    },
  } as unknown as ToolExecutionContext;
  await assert.rejects(
    assertManagedCuaInput(
      'powershell -ExecutionPolicy Bypass -File "C:/work/unsafe script.ps1"',
      local,
    ),
    /pressKey/,
  );
  await assertManagedCuaInput("pwsh -File good.ps1", local);
  await assertManagedCuaInput("pwsh -File //share/unrelated.ps1", local);
  await assertManagedCuaInput("pwsh -File other.ps1", { ...local, turnId: "other" });
  assert.equal(reads, 2);
});
