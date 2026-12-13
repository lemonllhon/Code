import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { LCODE_AGENT_PROVIDER, parseSubagentMarkdownSelection } from "@lcode/shared";
import { normalizeSubagentModelSelection } from "./subagentModelSelection.js";
import { createSubagentsService } from "./subagentsService.js";
import { resolveSubagentStateFile } from "./subagentStorage.js";

test("subagent storage keeps independent speed and leaves absent speed as inheritance", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "lcode-speed-"));
  assert.ok(resolve(homeDir).startsWith(resolve(tmpdir()) + sep));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const options = { homeDir, isDesktopRuntime: true };
  const service = createSubagentsService(options);
  const selection = {
    providerId: "fixture",
    modelId: "fixture-model",
    options: { reasoningLevel: "high", speed: "priority" },
  };
  assert.deepEqual(normalizeSubagentModelSelection(selection), selection);
  await Promise.all([
    service.setBuiltInModelOverride({ agentName: "general-purpose", modelSelection: selection }),
    service.setPluginAgentModelOverride({
      agentId: "plugin:fixture:review",
      modelSelection: selection,
    }),
  ]);
  const saved = JSON.parse(await readFile(await resolveSubagentStateFile(options), "utf8"));
  assert.deepEqual(saved.builtInModelSelectionOverrides["general-purpose"], selection);
  assert.deepEqual(saved.pluginAgentModelSelectionOverrides["plugin:fixture:review"], selection);
  for (const scope of ["user", "workspace"] as const) {
    const config = {
      name: `fixture-${scope}`,
      description: "Fixture",
      systemPrompt: "Fixture instructions",
      modelSelection: selection,
    };
    const created = await service.createAgent({
      scope,
      workspacePath: homeDir,
      provider: LCODE_AGENT_PROVIDER,
      config,
    });
    await service.updateAgent({
      agentId: created.agent.id,
      scope,
      workspacePath: homeDir,
      provider: LCODE_AGENT_PROVIDER,
      oldFilePath: created.agent.path!,
      config: { ...config, systemPrompt: "Updated fixture instructions" },
    });
    const reloaded = await createSubagentsService(options).list({
      workspacePath: homeDir,
      provider: LCODE_AGENT_PROVIDER,
    });
    assert.deepEqual(
      reloaded.agents.find((agent) => agent.name === config.name)?.modelSelection,
      selection,
    );
  }
  assert.deepEqual(parseSubagentMarkdownSelection({ model: "fixture/m", thoughtLevel: "high" }), {
    providerId: "fixture",
    modelId: "m",
    options: { reasoningLevel: "high" },
  });
  assert.equal(parseSubagentMarkdownSelection({ model: "inherit", speed: "fast" }), undefined);
  await service.setBuiltInModelOverride({ agentName: "general-purpose" });
  assert.deepEqual(
    JSON.parse(await readFile(await resolveSubagentStateFile(options), "utf8"))
      .pluginAgentModelSelectionOverrides["plugin:fixture:review"],
    selection,
  );

  await service.setWorkflowRoleModelOverride({ role: "review", modelSelection: selection });
  const listedWithRole = await service.list({
    workspacePath: homeDir,
    provider: LCODE_AGENT_PROVIDER,
  });
  assert.deepEqual(listedWithRole.workflowRoleModelOverrides, { review: selection });

  await service.setWorkflowRoleModelOverride({ role: "review", modelSelection: undefined });
  const listedAfterClear = await service.list({
    workspacePath: homeDir,
    provider: LCODE_AGENT_PROVIDER,
  });
  assert.deepEqual(listedAfterClear.workflowRoleModelOverrides, {});
});
