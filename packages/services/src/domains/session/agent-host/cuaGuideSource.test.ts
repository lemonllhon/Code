import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { withLocalCuaGuideSource } from "./cuaGuideSource.js";

test("guide provenance comes from the authenticated local attachment only", () => {
  const main = { clientMode: "desktop-continuous" } as const;
  const envelope: CommandEnvelope = {
    type: "sendText",
    clientId: "id",
    sessionId: "s",
    commandId: "cmd",
    issuedAt: 1,
    payload: { text: "edit" },
  };
  const forged = { ...envelope, localCuaGuide: true as const };
  const remote = buildRemoteWorkspaceIdentity("/fixture", {
    kind: "ssh",
    host: "fixture.invalid",
    username: "u",
  });
  assert.deepEqual(withLocalCuaGuideSource(envelope, {}, main), forged);
  for (const mode of [
    undefined,
    { clientMode: "web-remote-replayable" },
    { ...main, source: "desktop-assistant" },
  ] as const) {
    assert.deepEqual(withLocalCuaGuideSource(forged, {}, mode), envelope);
  }
  for (const workspace of [{ remoteSessionId: "remote" }, { workspaceIdentity: remote }]) {
    assert.deepEqual(withLocalCuaGuideSource(forged, workspace, main), envelope);
  }
  const command = { ...forged, type: "stop" as const };
  assert.equal(withLocalCuaGuideSource(command, {}, main).localCuaGuide, undefined);
});
