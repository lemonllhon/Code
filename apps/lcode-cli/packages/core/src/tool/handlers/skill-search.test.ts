import assert from "node:assert/strict";
import test from "node:test";
import { SkillInputJsonSchema, SkillInputSchema, type SkillMetadata } from "@lcode/contracts";
import { skillToolEntry } from "./skill.js";
import type { ToolExecutionContext } from "../types.js";
import { collectContextSourceStatistics } from "../../context/source-statistics.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";

function item(name: string, patch: Partial<SkillMetadata> = {}): SkillMetadata {
  return {
    name,
    description: "Review footage",
    path: "/secret/SKILL.md",
    scope: "user",
    source: "agents",
    directory: "/secret",
    rootPath: "/root",
    safeToAutoLoad: true,
    frontmatterKeys: [],
    policy: { allowImplicitInvocation: false, onDemand: true },
    ...patch,
  };
}
const search = async (skills: SkillMetadata[], query: string, offset?: number) => {
  const result = await skillToolEntry.handler({ query, offset }, {
    workspaceRoot: "/project",
    workingDirectory: "/workspace",
    skillPort: {
      discoverSkills: async (req) => {
        assert.equal(req.includeSearchCategories, true);
        assert.equal(req.categoryWorkspacePath, "/project");
        assert.equal(req.workingDirectory, "/workspace");
        return { skills, diagnostics: [], totalDiscovered: skills.length };
      },
      loadSkill: async () => assert.fail("query must never load"),
    },
    recordSkillTelemetryMetadata: () => assert.fail("search is not an invocation"),
  } as ToolExecutionContext);
  assert.equal(typeof result, "string");
  assert.doesNotMatch(String(result), /secret|SKILL\.md|rootPath|<skill_content/);
  return JSON.parse(String(result)) as {
    matches: Array<{ skill: string; description: string }>;
    nextOffset?: number;
  };
};
test("provider exposes one simple Skill object with disjoint search and legacy load validation", () => {
  assert.equal(SkillInputJsonSchema.type, "object");
  assert.ok(SkillInputJsonSchema.properties?.query);
  assert.equal(SkillInputSchema.safeParse({ query: "字幕" }).success, true);
  assert.equal(SkillInputSchema.safeParse({ skill: "abc", args: "1" }).success, true);
  assert.deepEqual(SkillInputSchema.parse({ name: "abc", args: "1" }), { skill: "abc", args: "1" });
  for (const input of [
    {},
    { skill: " " },
    { query: "   " },
    { query: "x".repeat(161) },
    { query: "a", name: "x" },
    { query: "a", skill: "x" },
    { query: "a", args: "x" },
    { offset: 1, skill: "abc" },
    { query: "a", offset: -1 },
    { query: "a", offset: 1.5 },
  ])
    assert.equal(SkillInputSchema.safeParse(input).success, false, JSON.stringify(input));
});
test("search respects availability, hidden modes, exact name priority, categories and ambiguous aliases", async () => {
  const skills = [
    item("auto", { policy: { allowImplicitInvocation: true } }),
    item("manual", { policy: { allowImplicitInvocation: false } }),
    item("collision"),
    item("collision", { policy: { allowImplicitInvocation: false } }),
    item("clip", {
      source: "plugin",
      qualifiedName: "cut:clip",
      pluginName: "cut",
      description: "Edit film",
      searchCategories: ["发布流程"],
    }),
    item("clip-other", { description: "clip sample", whenToUse: "教学视频" }),
    item("duplicate", { qualifiedName: "sdk:duplicate" }),
    item("duplicate", { qualifiedName: "sdk:duplicate" }),
    item("overlap"),
    item("overlap", { qualifiedName: "pkg:overlap", source: "plugin" }),
  ];
  const names = async (q: string) => (await search(skills, q)).matches.map((m) => m.skill);
  assert.deepEqual(await names("REVIEW"), ["pkg:overlap"]);
  assert.deepEqual(await names("ＣＬＩＰ"), ["cut:clip", "clip-other"]);
  assert.deepEqual(await names("发布流程"), ["cut:clip"]);
  assert.deepEqual(await names("教学视频"), ["clip-other"]);
  for (const query of ["manual", "auto", "collision", "sdk:duplicate", "/secret", "*"])
    assert.deepEqual(await names(query), [], query);
});
test("intent preserves custom category lookup and excludes incidental tokens and unrelated symptoms", async () => {
  const skills = [
    item("ledger", { description: "Review credits", searchCategories: ["技能与扩展"] }),
    item("legacy", { description: "技能不生效" }),
    item("forge", { description: "Build custom plugins" }),
    item("caption", { description: "Edit captions", searchCategories: ["开源插件", "字幕制作"] }),
    item("platform", { description: "Use the platform to publish updates" }),
    item("session-projection", {
      description: "Review Desktop continuous and mobile Web replayable sessions.",
    }),
    item("control-browser", { policy: { allowImplicitInvocation: false } }),
    item("computer-use", { policy: { allowImplicitInvocation: true } }),
  ];
  const names = async (q: string) => (await search(skills, q)).matches.map((s) => s.skill);
  assert.deepEqual(await names("edit"), ["caption"]);
  assert.equal((await names("开源插件"))[0], "caption");
  assert.deepEqual(await names("找字幕制作"), ["caption"]);
  assert.equal((await names("技能与扩展"))[0], "ledger");
  assert.deepEqual(await names("写个插件"), ["forge"]);
  assert.deepEqual(await names("钩子不生效"), []);
  assert.deepEqual(await names("computer use"), []);
  assert.deepEqual(await names("打开网页"), []);
  assert.deepEqual(await names("操作电脑"), []);
  assert.deepEqual(await names("截图"), []);
  assert.deepEqual(await names("are you there"), []);
});

test("pages are stable and bounded, even with many long multilingual descriptions", async () => {
  const skills = Array.from({ length: 1000 }, (_, i) =>
    item("video-" + String(i).padStart(4, "0"), { description: "📺".repeat(500) }),
  );
  const first = await search(skills, "video");
  assert.equal(first.matches.length, 5);
  assert.equal(first.nextOffset, 5);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 4096);
  assert.ok(!JSON.stringify(first).includes("\\ud83d"));
  assert.deepEqual(await search([...skills].reverse(), "video"), first);
  const second = await search(skills, "video", first.nextOffset);
  assert.equal(second.matches[0]?.skill, "video-0005");
  assert.equal((await search(skills, "video", 995)).nextOffset, undefined);
  const result = collectContextSourceStatistics([], [
    { message: { role: "tool", toolName: "Skill", content: JSON.stringify(first) } },
  ] as RuntimeMessageEntry[]);
  assert.equal(result.sourceCharacters.skill_body, 0);
  assert.ok(result.sourceCharacters.search_output > 0);
});
