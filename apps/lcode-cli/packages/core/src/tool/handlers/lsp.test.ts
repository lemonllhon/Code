import assert from "node:assert/strict";
import test from "node:test";
import { CapabilityExposure } from "../capability-exposure.js";
import { PermissionService } from "../../permission/service.js";
import { createToolExecutor } from "../executor/impl.js";
import { lspToolEntry } from "./lsp.js";
import { createToolRegistry } from "../registry.js";
import { registerBuiltInTools } from "./index.js";
import type { ToolExecutionContext } from "../types.js";

test("LSP registration follows the runtime capability and tool policy", () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry);
  assert.equal(registry.has("LSP"), false);
  registerBuiltInTools(registry, { includeLsp: true, allowedTools: ["LSP"] });
  assert.equal(registry.has("LSP"), true);
  registerBuiltInTools(registry, { allowedTools: ["LSP"] });
  assert.equal(registry.has("LSP"), false);
  const denied = createToolRegistry();
  registerBuiltInTools(denied, { includeLsp: true, disallowedTools: ["LSP"] });
  assert.equal(denied.has("LSP"), false);
});
test("LSP sends a zero based cursor and never grants Read evidence", async () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { includeLsp: true });
  const entry = registry.get("LSP")!;
  const state = new Map();
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    readFileState: state,
    abortSignal: new AbortController().signal,
    lspPort: {
      async query(request: { position: unknown }) {
        assert.deepEqual(request.position, { line: 1, character: 3 });
        return {
          status: "ok",
          operation: "hover",
          hover: { text: "User" },
          omitted: 0,
          truncated: false,
        };
      },
    },
  } as unknown as ToolExecutionContext;
  const result = await entry.handler(
    { operation: "hover", file_path: "a.ts", line: 2, character: 4 },
    context,
  );
  assert.match(JSON.stringify(result), /User/);
  assert.equal(state.size, 0);
  await assert.rejects(async () =>
    entry.handler({ operation: "hover", file_path: "a.ts", line: 0, character: 1 }, context),
  );
});

test("real executor enforces permission before LSP and preserves parseable Unicode in the model budget", async () => {
  const registry = createToolRegistry();
  registry.register(lspToolEntry);
  let attempts = 0;
  const executor = createToolExecutor({
    registry,
    sessionId: "test" as never,
    getWorkingDirectory: () => process.cwd(),
    permissionService: new PermissionService({ disallowedTools: new Set(["LSP"]) }),
    emitEvent: async () => {},
    lspPort: {
      async query() {
        attempts++;
        throw Error("unexpected call");
      },
    },
  });
  const denied = await executor.execute({
    id: "denied",
    name: "LSP",
    input: { file_path: "a.ts", operation: "hover", line: 1, character: 1 },
  });
  assert.equal(denied.success, false);
  assert.equal(attempts, 0);
  const long = lspToolEntry.formatModelContent!({
    operation: "hover",
    status: "ok",
    hover: { text: "中文😀".repeat(3900) },
    truncated: false,
    omitted: 0,
  });
  assert.ok(typeof long === "string");
  assert.ok(Buffer.byteLength(long) <= 20480);
  const parsed = JSON.parse(long);
  assert.equal(parsed.status, "partial");
  assert.ok(parsed.truncated);
  assert.ok(parsed.hover.text.isWellFormed());
});

test("both Explore branches describe only admitted LSP tools and grouped exposure keeps one entry", () => {
  for (const embeddedSearchEnabled of [true, false]) {
    const registry = createToolRegistry();
    const exposure = new CapabilityExposure(registry);
    for (const includeLsp of [true, true, false]) {
      registerBuiltInTools(registry, {
        includeLsp,
        includeAgent: true,
        includeToolSearch: true,
        embeddedSearchEnabled,
        silentDuplicateWarnings: true,
        agentProfiles: [
          {
            name: "lookup",
            source: "user",
            description: "Inspect types",
            tools: ["Read", "LSP"],
            systemPrompt: "Inspect",
          },
        ],
      });
      const snapshot = exposure.project(registry.toContracts(), "read", "grouped");
      assert.equal(snapshot.tools.filter((tool) => tool.name === "LSP").length, Number(includeLsp));
      assert.equal(snapshot.admit("LSP"), includeLsp ? undefined : "not_registered");
      const description = snapshot.tools.find((tool) => tool.name === "Agent")!.description;
      assert.equal(description.includes("LSP"), includeLsp);
    }
  }
});
