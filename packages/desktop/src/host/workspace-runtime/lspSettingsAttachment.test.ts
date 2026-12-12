import assert from "node:assert/strict";
import test from "node:test";
import type { IServerChannel } from "@lcode/rpc";
import { ISettingService, ServiceCollection } from "@lcode/services";
import { createSettingService } from "@lcode/services/node";
import { attachLspSettings } from "./lspSettingsAttachment.js";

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
