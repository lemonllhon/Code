import assert from "node:assert/strict";
import test from "node:test";
import { convertToLCodeAgentMcpServer, LCODE_PLUGIN_CREATOR_ID } from "@lcode/shared";
import { loadPluginCreatorPrefill } from "./pluginCreatorPrefill.js";
import { selectCommandsForScope, selectSkillsForScope } from "./pluginCapabilityProjection.js";
import {
  buildScopedPluginHookRows,
  mergeLiveWorkspaceHookTrustStates,
} from "./pluginHookProjection.js";
import {
  EMPTY_FORM,
  hasValidMcpHeadersJson,
  hasValidMcpOAuthJson,
  jsonDraftToForm,
  serverToForm,
} from "./mcpSettingsShared.js";
import {
  buildServerList,
  DEFAULT_MCP_CONFIG,
  makeServerId,
} from "@/features/settings/plugins-mcp/store/mcpStoreHelpers.js";

test("loadPluginCreatorPrefill matches official lcode-plugins-official ID and rejects legacy zcode/third-party", async () => {
  const makeSkill = (pluginId: string) => ({
    id: `plugin:${pluginId}:plugin-creator`,
    name: "plugin-creator",
    description: "Create plugins",
    path: "/cache/plugin-creator/SKILL.md",
    scope: "plugin" as const,
    enabled: true,
    pluginId,
  });

  const canonical = await loadPluginCreatorPrefill(
    async () => ({ skills: [makeSkill("plugin-creator@lcode-plugins-official")] as never }),
    () => true,
  );
  assert.ok(canonical?.initialPrompt?.includes("plugin-creator"));

  for (const untrusted of ["plugin-creator@zcode-plugins-official", "plugin-creator@third-party"]) {
    await assert.rejects(
      loadPluginCreatorPrefill(
        async () => ({ skills: [makeSkill(untrusted)] as never }),
        () => true,
      ),
      /plugin_creator_unavailable/,
    );
  }
  assert.equal(LCODE_PLUGIN_CREATOR_ID, "plugin-creator@lcode-plugins-official");
});

test("selectSkillsForScope and selectCommandsForScope match exact lcode-plugins-official identities", () => {
  const scopedPlugins = [
    { id: "skill-creator@lcode-plugins-official", name: "skill-creator", enabled: true },
    { id: "lemon-workflow@lcode-plugins-official", name: "lemon-workflow", enabled: true },
  ];
  const skills = selectSkillsForScope(
    [
      {
        name: "skill-creator",
        scope: "plugin",
        pluginId: "skill-creator@lcode-plugins-official",
        pluginName: "skill-creator",
      } as Parameters<typeof selectSkillsForScope>[0][number],
      {
        name: "workflow",
        scope: "plugin",
        pluginId: "lemon-workflow@lcode-plugins-official",
        pluginName: "lemon-workflow",
      } as Parameters<typeof selectSkillsForScope>[0][number],
      {
        name: "retired",
        scope: "plugin",
        pluginId: "skill-creator@zcode-plugins-official",
        pluginName: "skill-creator",
      } as Parameters<typeof selectSkillsForScope>[0][number],
    ],
    scopedPlugins,
    "user",
  );
  assert.equal(skills.length, 2);

  const commands = selectCommandsForScope(
    [
      {
        id: "cmd1",
        name: "/create",
        source: "plugin",
        pluginName: "skill-creator",
        pluginMarketplace: "lcode-plugins-official",
      } as Parameters<typeof selectCommandsForScope>[0][number],
      {
        id: "cmd2",
        name: "/retired",
        source: "plugin",
        pluginName: "skill-creator",
        pluginMarketplace: "zcode-plugins-official",
      } as Parameters<typeof selectCommandsForScope>[0][number],
    ],
    scopedPlugins,
    "user",
  );
  assert.equal(commands.length, 1);
});

test("buildScopedPluginHookRows filters disabled/missing plugins and mergeLiveWorkspaceHookTrustStates overlays live trust", () => {
  const rows = buildScopedPluginHookRows({
    plugins: [
      {
        id: "lemon-workflow@lcode-plugins-official",
        name: "lemon-workflow",
        enabled: true,
        hookDetails: [
          {
            event: "PreToolUse",
            type: "command",
            command: "echo ok",
            sourcePath: "hooks.json",
            runnable: true,
          },
        ],
      },
      {
        id: "disabled-plugin@mkt",
        name: "disabled-plugin",
        enabled: false,
        hookDetails: [
          {
            event: "Stop",
            type: "command",
            command: "echo no",
            sourcePath: "hooks.json",
            runnable: true,
          },
        ],
      },
      {
        id: "missing-plugin@mkt",
        name: "missing-plugin",
        enabled: true,
        packageStatus: "missing",
        hookDetails: [
          {
            event: "Stop",
            type: "command",
            command: "echo missing",
            sourcePath: "hooks.json",
            runnable: true,
          },
        ],
      },
    ],
    availablePlugins: [],
    scope: "project",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.pluginScope, "workspace");

  const merged = mergeLiveWorkspaceHookTrustStates(
    [
      {
        id: "rev-1",
        event: "PreToolUse",
        type: "command",
        command: "echo hook",
        enabled: true,
        workspaceHook: {
          workspaceIdentity: "ws-1",
          bundleDigest: "bundle-1",
          hookDeclarationDigest: "decl-1",
          reviewItemId: "rev-1",
          sourceFileIndex: 0,
          sourceRootEnabled: true,
          declarationEnabled: true,
          runtimeHooksEnabled: true,
          configuredEnabled: true,
          sourcePath: "/ws/.lcode/config.json",
          trustState: "pending_trust",
        },
      },
    ],
    {
      sess1: {
        workspacePath: "/ws",
        request: {
          interactionId: "i1",
          createdAt: 100,
          workspaceIdentity: "ws-1",
          bundleDigest: "bundle-1",
          reviewFlowId: "f1",
          generation: 1,
          items: [
            {
              reviewItemId: "rev-1",
              trustState: "trusted_persistent",
            },
          ],
        } as unknown as Parameters<typeof mergeLiveWorkspaceHookTrustStates>[1][string]["request"],
      },
    },
    "/ws",
    "ws-1",
  );
  assert.equal(merged[0]?.workspaceHook?.trustState, "trusted_persistent");
});

test("MCP settings shared helpers guard invalid versionProbeTimeoutMs, preserve http_headers/enabled, and validate JSON", () => {
  const reopened = serverToForm({
    id: "s1",
    name: "bigmodel",
    source: "zcodeagentmcp",
    scope: "user",
    enabled: false,
    config: {
      type: "http",
      url: "https://example.test/mcp",
      http_headers: { Authorization: "Bearer secret" },
      versionProbeTimeoutMs: -1,
    },
  });
  assert.equal(reopened.versionProbeTimeoutMs, "");
  assert.ok(reopened.headers.includes("Bearer secret"));
  assert.equal(reopened.enabled, false);

  const fromJson = jsonDraftToForm(
    JSON.stringify({
      demo: {
        type: "http",
        url: "https://example.test/mcp",
        http_headers: { "X-Key": "abc" },
        enabled: false,
      },
    }),
    EMPTY_FORM,
  );
  assert.ok(fromJson.headers.includes("X-Key"));
  assert.equal(fromJson.enabled, false);

  assert.equal(hasValidMcpHeadersJson({ type: "http", headers: "{bad" }), false);
  assert.equal(hasValidMcpHeadersJson({ type: "http", headers: '{"k": 123}' }), false);
  assert.equal(hasValidMcpHeadersJson({ type: "http", headers: '{"k": "v"}' }), true);
  assert.equal(hasValidMcpOAuthJson({ type: "http", oauth: "[]" }), false);
  assert.equal(
    hasValidMcpOAuthJson({ type: "http", oauth: '{"type":"authorization_code"}' }),
    true,
  );

  const converted = convertToLCodeAgentMcpServer("stdio-demo", {
    type: "stdio",
    command: "node",
    args: ["server.js"],
    cwd: "/srv/app",
  });
  assert.ok(converted && "command" in converted);
  assert.equal(converted.cwd, "/srv/app");
});

test("mcpStoreHelpers avoids path collisions, prefers disk enabled state, and preserves authorization/failureKind", () => {
  const idA = makeServerId("zcodeagentmcp", "demo", "/team-a/org/app");
  const idB = makeServerId("zcodeagentmcp", "demo", "/team-b/org/app");
  assert.notEqual(idA, idB);

  const previous = buildServerList(
    DEFAULT_MCP_CONFIG,
    [
      {
        source: "zcodeagentmcp",
        scope: "user",
        name: "oauth-srv",
        config: { url: "https://a.test" },
        enabled: true,
      },
    ],
    {},
    new Set(),
    [],
  );
  previous[0]!.authorization = {
    type: "oauth_authorization_code",
    authorizationUrl: "https://auth.test",
    startedAt: "2026-01-01T00:00:00Z",
  };
  previous[0]!.failureKind = "oauth_authorization_failed";
  previous[0]!.serverRequestId = "req-1";

  const rebuilt = buildServerList(
    DEFAULT_MCP_CONFIG,
    [
      {
        source: "zcodeagentmcp",
        scope: "user",
        name: "oauth-srv",
        config: { url: "https://a.test" },
        enabled: false,
      },
    ],
    {},
    new Set(),
    previous,
  );
  assert.equal(
    rebuilt[0]?.enabled,
    false,
    "fresh enabledBySource must override stale prev.enabled",
  );
  assert.equal(rebuilt[0]?.authorization?.authorizationUrl, "https://auth.test");
  assert.equal(rebuilt[0]?.failureKind, "oauth_authorization_failed");
  assert.equal(rebuilt[0]?.serverRequestId, "req-1");
});
