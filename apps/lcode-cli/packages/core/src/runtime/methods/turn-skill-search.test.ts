import assert from "node:assert/strict";
import test from "node:test";
import type { ModelTextRequest, SkillMetadata } from "@lcode/contracts";
import type { AgentRuntime } from "../agent-runtime.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { ensureContextInitialized } from "./context.js";
import { buildSkillUsageDetails } from "./context-usage.js";
import { collectContextSourceStatistics } from "../../context/source-statistics.js";

const candidate: SkillMetadata = {
  name: "cut-it",
  description: "Trim clips for presentations",
  source: "plugin",
  scope: "user",
  path: "/fixture/cut-it/SKILL.md",
  directory: "/fixture/cut-it",
  rootPath: "/fixture",
  pluginName: "studio",
  qualifiedName: "studio:cut-it",
  safeToAutoLoad: true,
  frontmatterKeys: [],
  policy: { allowImplicitInvocation: false, onDemand: true },
};
for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    deliveryKind + " searches, selects and loads an unlisted skill in separate model steps",
    async (t) => {
      const requests: ModelTextRequest[] = [];
      let searches = 0;
      let loads = 0;
      const { runtime, model } = createMockRuntime(
        {
          mode: "yolo",
          clientMode: deliveryKind,
          deliveryKind,
          toolAllowlist: ["Skill"],
          modelStreaming: "off",
        },
        undefined,
        undefined,
        {
          skillPort: {
            discoverSkills: async (req) => {
              if (req.includeSearchCategories) searches++;
              return {
                skills: [
                  req.includeSearchCategories
                    ? { ...candidate, searchCategories: ["后期制作"] }
                    : candidate,
                ],
                diagnostics: [],
                totalDiscovered: 1,
              };
            },
            loadSkill: async (request) => {
              assert.equal(request.name, candidate.qualifiedName);
              loads++;
              return {
                metadata: candidate,
                baseDirectory: candidate.directory,
                content: "Observe storyboard instructions.",
                bytesRead: 32,
                sizeBytes: 32,
                truncated: false,
              };
            },
          },
        },
      );
      runtime.ensureContextInitialized = ensureContextInitialized;
      t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());
      model.generateText = async (request) => {
        requests.push(request);
        const i = requests.length;
        if (i <= 2)
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [
              {
                id: "step-" + i,
                name: "Skill",
                input: i === 1 ? { query: "后期制作" } : { skill: "studio:cut-it" },
              },
            ],
          };
        return { text: "Done", finishReason: "stop", usage: {} };
      };
      await runtime.executeTurn("帮我把几个片段剪成演示短片");
      assert.equal(requests.length, 3);
      const [first, second, last] = requests.map((req) => JSON.stringify(req.messages));
      assert.doesNotMatch(first!, /cut-it|Trim clips|后期制作|storyboard/);
      const skill = requests[0]?.tools?.find((s) => s.name === "Skill");
      assert.match(skill?.description ?? "", /query/);
      assert.match(second!, /studio:cut-it/);
      assert.doesNotMatch(second!, /storyboard|\/fixture/);
      assert.match(last!, /Observe storyboard instructions/);
      assert.equal(searches, 1);
      assert.equal(loads, 1);
      assert.deepEqual(buildSkillUsageDetails.call(runtime), []);
      const stats = collectContextSourceStatistics(
        [],
        runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      );
      assert.ok(stats.sourceCharacters.search_output > 0);
      assert.ok(stats.sourceCharacters.skill_body > 0);
      assert.deepEqual(requests[0]?.tools, requests[2]?.tools);
    },
  );
}

test("skill usage follows the visible names-only budget, without paths or undisclosed categories", () => {
  const automatic = {
    ...candidate,
    name: "short",
    qualifiedName: "studio:short",
    policy: { allowImplicitInvocation: true },
  };
  const { runtime } = createMockRuntime({ skillMetadataBudget: 1 });
  runtime.skillLoadOutcome = {
    skills: [automatic, candidate],
    diagnostics: [],
    totalDiscovered: 2,
  };
  const details = buildSkillUsageDetails.call(runtime);
  assert.equal(details.length, 1);
  assert.equal(details[0]?.name, "short");
  assert.equal(details[0]?.chars, "- studio:short (alias: short)".length);
});
