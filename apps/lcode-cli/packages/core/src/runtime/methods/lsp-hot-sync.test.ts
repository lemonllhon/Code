import assert from "node:assert/strict";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { syncLspToolAvailability } from "./embedded-search-branch.js";
import { prepareTurnProjectContext } from "./turn-project-context.js";

test("syncLspToolAvailability hot-toggles LSP tool and preserves KV-cache when unchanged", async () => {
  let available = false;
  const { runtime, model } = createMockRuntime(
    { toolAllowlist: ["Read", "LSP"] },
    undefined,
    undefined,
    {
      lspPort: {
        async refresh() {},
        availableFor: () => available,
        query: async () => assert.fail("hot-sync must not invoke LSP queries"),
      },
    },
  );

  const initialTools = runtime.getTools(model);
  const initialCache = runtime.cachedTools;
  assert.ok(initialCache !== null);
  assert.equal(
    initialTools.some((tool) => tool.name === "LSP"),
    false,
  );

  // Availability unchanged -> cachedTools must remain untouched (KV-cache preserved).
  await syncLspToolAvailability.call(runtime);
  assert.strictEqual(runtime.cachedTools, initialCache);

  // External authorization enables LSP -> hot-registered without starting a new turn.
  available = true;
  await syncLspToolAvailability.call(runtime);
  const enabledTools = runtime.getTools(model);
  const enabledCache = runtime.cachedTools;
  assert.equal(
    enabledTools.some((tool) => tool.name === "LSP"),
    true,
  );
  assert.notStrictEqual(enabledCache, initialCache);

  // Redundant sync with same state -> keeps the new cache untouched.
  await syncLspToolAvailability.call(runtime);
  assert.strictEqual(runtime.cachedTools, enabledCache);

  // External revocation disables LSP -> hot-removed immediately.
  available = false;
  await syncLspToolAvailability.call(runtime);
  const disabledTools = runtime.getTools(model);
  assert.equal(
    disabledTools.some((tool) => tool.name === "LSP"),
    false,
  );
});

test("syncLspToolAvailability respects tool disallowlist policy without busting cache", async () => {
  let available = true;
  const { runtime, model } = createMockRuntime(
    { toolAllowlist: ["Read", "LSP"], toolDisallowlist: ["LSP"] },
    undefined,
    undefined,
    {
      lspPort: {
        async refresh() {},
        availableFor: () => available,
        query: async () => assert.fail("hot-sync must not invoke LSP queries"),
      },
    },
  );

  runtime.getTools(model);
  const initialCache = runtime.cachedTools;
  assert.ok(initialCache !== null);
  await syncLspToolAvailability.call(runtime);
  assert.strictEqual(runtime.cachedTools, initialCache);
  assert.equal(
    runtime.getTools(model).some((tool) => tool.name === "LSP"),
    false,
  );
  available = false;
  await syncLspToolAvailability.call(runtime);
  assert.strictEqual(runtime.cachedTools, initialCache);
  assert.equal(
    runtime.getTools(model).some((tool) => tool.name === "LSP"),
    false,
  );
});

test("syncLspToolAvailability re-probes routed multi-project members on hot config change", async () => {
  const projectContext = projectContextForDefinition(
    { id: "p", name: "Project", primaryFolderPath: "/web", sourceFolderPaths: ["/web", "/api"] },
    { workspacePath: "/web" },
  );
  for (const member of projectContext.members) member.routeToken = `route-${member.memberId}`;

  let remoteExtensions: string[] = [];
  let capabilityCalls = 0;
  const { runtime, model } = createMockRuntime(
    { toolAllowlist: ["Read", "LSP"] },
    undefined,
    undefined,
    {
      fileSystemPort: {} as never,
      projectNativeCall: async ({ operation }) => {
        assert.equal(operation.method, "capabilities");
        capabilityCalls++;
        return { version: 1, extensions: remoteExtensions };
      },
    },
  );

  // Establish active multi-project scope via an initial turn while LSP is disabled.
  await prepareTurnProjectContext(runtime, { projectContext } as never, new AbortController().signal);
  assert.equal(
    runtime.getTools(model).some((tool) => tool.name === "LSP"),
    false,
  );
  const callsAfterTurn = capabilityCalls;

  // Authorize one routed member externally and trigger hot sync.
  remoteExtensions = [".ts"];
  await syncLspToolAvailability.call(runtime);
  assert.ok(capabilityCalls > callsAfterTurn, "hot sync must re-probe routed member capabilities");
  assert.equal(
    runtime.getTools(model).some((tool) => tool.name === "LSP"),
    true,
  );

  // Revoke externally and trigger hot sync again.
  remoteExtensions = [];
  await syncLspToolAvailability.call(runtime);
  assert.equal(
    runtime.getTools(model).some((tool) => tool.name === "LSP"),
    false,
  );
});
