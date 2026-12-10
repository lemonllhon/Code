import assert from "node:assert/strict";
import test from "node:test";
import {
  capabilityExposureModeSchema,
  DEFAULT_PROTOCOL_CAPABILITY_EXPOSURE_MODE,
} from "./capabilityExposure.js";
import {
  lcodeSessionCreateParamsSchema,
  lcodeSessionResumeParamsSchema,
} from "../../lcode-protocol/index.js";
import { commandPayloadSchemas } from "../../lcode-protocol-v4/command.js";

test("protocol capability exposure defaults at materialization, not by adding fields to old client payloads", () => {
  assert.equal(DEFAULT_PROTOCOL_CAPABILITY_EXPOSURE_MODE, "grouped");
  const create = { workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" } };
  assert.equal(lcodeSessionCreateParamsSchema.parse(create).capabilityExposure, undefined);
  assert.equal(
    lcodeSessionResumeParamsSchema.parse({ sessionId: "fixture" }).capabilityExposure,
    undefined,
  );
  assert.equal(
    commandPayloadSchemas.createSession.parse({ workspaceId: "/fixture" }).capabilityExposure,
    undefined,
  );
});

test("legacy create, resume and V4 create validate the same internal modes", () => {
  for (const mode of ["full", "shadow", "grouped"]) {
    assert.equal(capabilityExposureModeSchema.parse(mode), mode);
    assert.equal(
      lcodeSessionCreateParamsSchema.parse({
        workspace: { workspacePath: "/fixture", workspaceKey: "/fixture" },
        capabilityExposure: mode,
      }).capabilityExposure,
      mode,
    );
    assert.equal(
      lcodeSessionResumeParamsSchema.parse({ sessionId: "fixture", capabilityExposure: mode })
        .capabilityExposure,
      mode,
    );
    assert.equal(
      commandPayloadSchemas.createSession.parse({
        workspaceId: "/fixture",
        capabilityExposure: mode,
      }).capabilityExposure,
      mode,
    );
  }
  for (const mode of [true, "on", "", null]) {
    assert.equal(
      lcodeSessionResumeParamsSchema.safeParse({ sessionId: "fixture", capabilityExposure: mode })
        .success,
      false,
    );
    assert.equal(
      commandPayloadSchemas.createSession.safeParse({
        workspaceId: "/fixture",
        capabilityExposure: mode,
      }).success,
      false,
    );
  }
});
