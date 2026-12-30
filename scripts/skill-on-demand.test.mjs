import assert from "node:assert/strict";
import { glob, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { createNodeSkillAdapter } from "../apps/lcode-cli/packages/adapters/src/skills/index.ts";
import { buildSkillsSection } from "../apps/lcode-cli/packages/core/src/context/sections/skills.ts";
import { skillToolEntry } from "../apps/lcode-cli/packages/core/src/tool/handlers/skill.ts";
import { estimateTokens } from "../apps/lcode-cli/packages/core/src/context/utils.ts";

import { createInputFacade } from "../apps/lcode-cli/packages/bootstrap/src/app/input-facade.ts";
import { createCommandCenter } from "../apps/lcode-cli/packages/cli/src/command-center.ts";
import { collectManualSkillReferences } from "../apps/lcode-cli/packages/core/src/runtime/methods/turn-skill-access.ts";

const modes = {
  auto: [
    "computer-use",
    "control-browser",
    "lcode-configuration-guide",
    "verifiable-delivery",
    "web-gui-tester",
  ],
  "on-demand": [
    "diagnosing-lcode-commands",
    "diagnosing-lcode-hooks",
    "diagnosing-lcode-mcp",
    "diagnosing-lcode-plugins",
    "diagnosing-lcode-skills",
    "dynamic-workflows",
    "plugin-creator",
    "skill-creator",
    "video-studio",
  ],
  manual: ["caveman", "ponytail"],
};
const catalog = async () => {
  const roots = [];
  for await (const dir of glob("apps/lcode-cli/plugins/*/skills"))
    roots.push({ path: resolve(dir), scope: "user", source: "plugin", priority: roots.length });
  const base = { workingDirectory: process.cwd(), roots };
  const adapter = createNodeSkillAdapter({ skipUserConfig: true });
  const outcome = await adapter.discoverSkills(base);
  return { roots, base, adapter, outcome };
};
test("bundled skills have purposeful defaults, overrides win, and only automatic skills consume the catalog", async (t) => {
  const { base, outcome } = await catalog();
  const policy = (s) =>
    s.policy?.onDemand ? "on-demand" : s.policy?.allowImplicitInvocation ? "auto" : "manual";
  for (const [mode, names] of Object.entries(modes)) {
    assert.deepEqual(
      outcome.skills
        .filter((s) => policy(s) === mode)
        .map((s) => s.name)
        .sort(),
      names,
    );
  }
  for (const budget of [1, 20000]) {
    const section = buildSkillsSection({ outcome, metadataBudget: budget });
    for (const skill of outcome.skills)
      assert.equal(
        section.content.includes(skill.qualifiedName),
        modes.auto.includes(skill.name),
        skill.name,
      );
    t.diagnostic(
      "catalog " +
        JSON.stringify({
          budget,
          bytes: Buffer.byteLength(section.content),
          estimatedTokens: estimateTokens(section.content),
        }),
    );
  }
  const path = (name) => outcome.skills.find((s) => s.name === name).path;
  const changed = await createNodeSkillAdapter({
    autoPaths: [path("caveman"), path("skill-creator")],
    manualPaths: [path("video-studio")],
    disabledPaths: [path("dynamic-workflows")],
    onDemandPaths: [path("control-browser")],
  }).discoverSkills(base);
  const lookup = (name) => changed.skills.find((s) => s.name === name);
  assert.equal(policy(lookup("caveman")), "auto");
  assert.equal(policy(lookup("skill-creator")), "auto");
  assert.equal(policy(lookup("video-studio")), "manual");
  assert.equal(policy(lookup("control-browser")), "on-demand");
  assert.equal(lookup("dynamic-workflows"), undefined);
});
test("every on-demand plugin is findable with Chinese keywords and can be loaded by the returned name", async () => {
  const { base, adapter } = await catalog();
  const withRoots = (request) => ({ ...request, roots: base.roots });
  const context = {
    workingDirectory: base.workingDirectory,
    skillPort: {
      discoverSkills: (req, opts) => adapter.discoverSkills(withRoots(req), opts),
      loadSkill: (req, opts) => adapter.loadSkill(withRoots(req), opts),
    },
  };
  const guide = await skillToolEntry.handler({ skill: "lcode-configuration-guide" }, context);
  assert.match(guide, /Skill\(\{query: "MCP 启动超时"\}\)/);
  for (const [query, name] of [
    ["命令不显示", "diagnosing-lcode-commands"],
    ["钩子没有触发", "diagnosing-lcode-hooks"],
    ["MCP 启动超时", "diagnosing-lcode-mcp"],
    ["插件版本", "diagnosing-lcode-plugins"],
    ["技能不生效", "diagnosing-lcode-skills"],
    ["编写工作流", "dynamic-workflows"],
    ["创建插件", "plugin-creator"],
    ["编写技能", "skill-creator"],
    ["剪辑视频", "video-studio"],
    ["portrait mp4", "video-studio"],
  ]) {
    const raw = await skillToolEntry.handler({ query }, context);
    assert.doesNotMatch(raw, /[\\/]SKILL\.md|<skill_content|caveman|ponytail|control-browser/u);
    const { matches } = JSON.parse(raw);
    const hit = matches[0]?.skill;
    assert.equal(hit?.split(":").at(-1), name, query);
    const content = await skillToolEntry.handler({ skill: hit }, context);
    assert.ok(content.includes('<skill_content name="' + name + '">'), name);
  }
});

test("task words distinguish browsing, desktop control, verification, authoring and diagnosis", async () => {
  const { base, roots } = await catalog();
  const request = {
    ...base,
    includeSearchCategories: true,
    roots: [
      ...roots,
      ...["agent-experience", "dep-refs", "session-projection", "react-best-practices"].map(
        (folder, i) => ({
          path: resolve(".agents/skills", folder),
          scope: "project",
          source: "agents",
          priority: roots.length + i,
        }),
      ),
    ],
  };
  const topics = {
    "control-browser": [
      "打开网页",
      "打开网站",
      "截图",
      "浏览器截图",
      "open website",
      "browser use",
      "screenshot",
    ],
    "computer-use": [
      "桌面应用",
      "操作电脑",
      "打开记事本",
      "桌面截图",
      "电脑",
      "native desktop",
      "computer use",
    ],
    "web-gui-tester": [
      "测试网页登录",
      "验证网站功能",
      "test web login",
      "测试登录页面",
      "检查网站登录",
    ],
    "verifiable-delivery": ["交付证据", "验收项目", "delivery evidence", "可验证交付"],
    "plugin-creator": ["写个插件", "帮我创建插件", "edit plugin", "create a plugin"],
    "skill-creator": ["创建一个技能", "帮我新建一个技能", "写个技能", "edit a skill"],
    "diagnosing-lcode-hooks": ["钩子不生效", "hooks not working"],
    "diagnosing-lcode-plugins": ["插件不生效", "插件不显示", "plugin not working", "debug plugin"],
    "diagnosing-lcode-skills": ["技能不显示", "修改后的技能不生效", "missing skills"],
    "diagnosing-lcode-mcp": ["MCP工具不显示"],
    "diagnosing-lcode-commands": ["命令不生效"],
    "agent-experience": ["优化工具描述", "模型工具设计", "tool schemas", "优化工具", "工具提示词"],
    "dep-refs": ["查找导出引用", "依赖引用", "export references"],
    "session-projection": ["会话投影", "会话事件", "session timeline"],
    "vercel-react-best-practices": [
      "React 性能优化",
      "优化React组件",
      "Next.js performance",
      "React hooks",
    ],
  };
  const initial = await createNodeSkillAdapter({ skipUserConfig: true }).discoverSkills(request);
  const onDemandPaths = initial.skills
    .filter((s) => Object.hasOwn(topics, s.name))
    .map((s) => s.path);
  const current = await createNodeSkillAdapter({
    skipUserConfig: true,
    onDemandPaths,
  }).discoverSkills(request);
  const context = {
    workingDirectory: base.workingDirectory,
    skillPort: {
      discoverSkills: async () => current,
      loadSkill: async () => assert.fail("search must not load"),
    },
  };
  const misses = [];
  for (const [name, queries] of Object.entries(topics)) {
    const expected = current.skills.find((s) => s.name === name);
    assert.ok(expected?.policy?.onDemand, name);
    for (const query of queries) {
      const { matches } = JSON.parse(await skillToolEntry.handler({ query }, context));
      if (matches[0]?.skill !== (expected.qualifiedName ?? name))
        misses.push([query, name, matches.map((s) => s.skill)]);
    }
  }
  assert.deepEqual(misses, []);
  for (const [query, avoid] of [
    ["操作电脑", ["control-browser", "session-projection"]],
    ["打开网页", ["computer-use", "session-projection"]],
    ["写个技能", ["plugin-creator", "web-gui-tester", "vercel-react-best-practices"]],
    ["钩子不生效", ["diagnosing-lcode-skills"]],
    ["React hooks", ["diagnosing-lcode-hooks"]],
  ]) {
    const { matches } = JSON.parse(await skillToolEntry.handler({ query }, context));
    assert.deepEqual(
      matches.filter(({ skill }) => avoid.includes(skill.split(":").at(-1))),
      [],
      query,
    );
  }
});

test("TUI preserves the original /lemon and /skill invocations without authorizing a copied expansion", async () => {
  const file = await readFile(
    "apps/lcode-cli/plugins/lemon-workflow-plugin/commands/lemon.md",
    "utf8",
  );
  const skills = file.match(/^skills: (.+)$/m)[1].split(", ");
  const turns = [];
  const history = [];
  const app = createInputFacade({
    prepareUserExecutionBoundary: async () => {},
    runtime: {
      getProjectId: () => "project",
      executeTurn: async (input, _attachments, options) => {
        turns.push({
          input,
          display: options.displayInput,
          names: collectManualSkillReferences(options.displayInput ?? input, input).map(
            (ref) => ref.name,
          ),
        });
        return { response: "ok" };
      },
    },
    inputHistoryStore: {
      recordInputHistory: async ({ text }) => {
        history.push(text);
      },
    },
  });
  const submit = createCommandCenter({
    getApp: async () => app,
    recordInputHistory: app.recordInputHistory,
    loadCustomCommand: async (name) => ({
      metadata: { name, skills, scope: "user", source: "plugin" },
      content: name === "shell" ? "!`echo no`" : file.split(/^---\r?$/m)[2] + "\n$injected",
    }),
  });
  await submit("/lemon   test", {});
  assert.equal(turns[0].display, "/lemon   test");
  assert.deepEqual(turns[0].names, skills);
  await submit("/skill lemon-workflow:ponytail work", {});
  assert.deepEqual(turns[1].names, ["lemon-workflow:ponytail"]);
  assert.deepEqual(history, ["/lemon   test", "/skill lemon-workflow:ponytail work"]);
  await submit(turns[0].input, {});
  assert.deepEqual(turns[2].names, []);
  await assert.rejects(submit("/shell", {}), /unsupported shell expansion/);
});
