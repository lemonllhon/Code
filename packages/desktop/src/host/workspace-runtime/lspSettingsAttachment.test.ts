import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { IServerChannel } from "@lcode/rpc";
import { ISettingService, ServiceCollection } from "@lcode/services";
import { createSettingService } from "@lcode/services/node";
import { attachLspSettings, runLspStatusInWorker } from "./lspSettingsAttachment.js";

test("LSP writes are exclusive to desktop local attachments, not the shared Host service", async () => {
  const settings = createSettingService();
  const services = new ServiceCollection().register(ISettingService, settings);
  for (const kind of ["local", "remote"] as const) {
    for (const mode of ["desktop-continuous", "web-remote-replayable"] as const) {
      const overrides = new Map<string, unknown>();
      attachLspSettings(overrides, services, mode, kind);
      const channels = new Map<string, IServerChannel>();
      services.exposeOnChannelServer(
        { registerChannel: (name, channel) => channels.set(name, channel) },
        overrides,
      );
      const channel = channels.get(ISettingService.channelName)!;
      const call = async (method: string) => channel.call("fixture", method, [{}]);
      if (kind === "local" && mode === "desktop-continuous") {
        await assert.rejects(call("getLspSettings"), /workspacePath/);
        await assert.rejects(call("getLspWorkspaceStatuses"), /workspacePaths/);
        await assert.rejects(call("notifyLspWorkspaceActivated"), /workspacePath/);
        await assert.rejects(call("getLspServerConfig"), /Method not found/);
        await assert.rejects(call("updateLspSettings"), /workspacePath/);
      } else {
        await assert.rejects(call("getLspSettings"), /Method not found/);
        await assert.rejects(call("getLspWorkspaceStatuses"), /Method not found/);
        await assert.rejects(call("notifyLspWorkspaceActivated"), /Method not found/);
        await assert.rejects(call("getLspServerConfig"), /Method not found/);
        await assert.rejects(call("updateLspSettings"), /Method not found/);
      }
      assert.equal(services.get(ISettingService).updateLspSettings, undefined);
      assert.equal(services.get(ISettingService).notifyLspWorkspaceActivated, undefined);
    }
  }
});

test("runLspStatusInWorker executes --lsp-status in an isolated worker with timeout and buffer limits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-lsp-worker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const okScript = join(dir, "ok.cjs");
  await writeFile(
    okScript,
    `process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), base: process.env.LCODE_DATA_BASE_DIR }) + "\\n");`,
    "utf8",
  );
  const parsed = (await runLspStatusInWorker(okScript, "/tmp/root", {
    LCODE_DATA_BASE_DIR: "/tmp/data",
  })) as { argv: string[]; base: string };
  assert.deepEqual(parsed, { argv: ["--lsp-status", "/tmp/root"], base: "/tmp/data" });

  const slowScript = join(dir, "slow.cjs");
  await writeFile(slowScript, `setTimeout(() => {}, 10_000);`, "utf8");
  await assert.rejects(
    runLspStatusInWorker(slowScript, "/tmp/root", {}, { timeoutMs: 80 }),
    /timed out/,
  );

  const loudScript = join(dir, "loud.cjs");
  await writeFile(loudScript, `process.stdout.write("x".repeat(4096));`, "utf8");
  await assert.rejects(
    runLspStatusInWorker(loudScript, "/tmp/root", {}, { maxBufferBytes: 256 }),
    /buffer limit/,
  );
});
