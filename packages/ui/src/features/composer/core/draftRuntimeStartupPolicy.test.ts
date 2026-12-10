import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  shouldDeferDraftRuntime,
  shouldDeferKnownSessionCatalogUntilSnapshot,
} from "./draftRuntimeStartupPolicy.js";

test("known historical session defers catalog hydration until initial snapshot unless slash menu is requested", () => {
  assert.equal(
    shouldDeferKnownSessionCatalogUntilSnapshot({
      sessionId: "sess_1",
      hasSessionConfigSnapshot: false,
      workspaceCatalogRequested: false,
    }),
    true,
  );
  assert.equal(
    shouldDeferKnownSessionCatalogUntilSnapshot({
      sessionId: "sess_1",
      hasSessionConfigSnapshot: true,
      workspaceCatalogRequested: false,
    }),
    false,
  );
  assert.equal(
    shouldDeferKnownSessionCatalogUntilSnapshot({
      sessionId: "sess_1",
      hasSessionConfigSnapshot: false,
      workspaceCatalogRequested: true,
    }),
    false,
  );
  assert.equal(
    shouldDeferKnownSessionCatalogUntilSnapshot({
      sessionId: null,
      hasSessionConfigSnapshot: false,
      workspaceCatalogRequested: false,
    }),
    false,
  );
  const remoteIdentity = buildRemoteWorkspaceIdentity("/srv/app", {
    kind: "ssh",
    host: "example.invalid",
    username: "user",
  });
  assert.equal(shouldDeferDraftRuntime(null, "D:\\project\\local"), false);
  assert.equal(shouldDeferDraftRuntime(null, remoteIdentity), true);
});
