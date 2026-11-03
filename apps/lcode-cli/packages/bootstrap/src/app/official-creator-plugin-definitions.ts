import type { OfficialPluginDefinition } from "./official-plugin-contracts.js";

/** Lemon 创建器必须从当前随包内容发布；旧作者、缓存或 CDN 不是发布输入。 */
export const OFFICIAL_CREATOR_PLUGIN_DEFINITIONS: readonly OfficialPluginDefinition[] = [
  {
    defaultEnabled: false,
    name: "lemon-video-studio",
    version: "0.1.0",
    listing: {
      author: { name: "Lemon" },
      category: "creator-tools",
      displayName: "Lemon Video Studio",
      displayName_i18n: { "zh-CN": "Lemon 视频工坊" },
      description_i18n: { "zh-CN": "探测、裁剪、拼接工作区素材，并渲染短片。" },
    },
    rootCandidates: [
      "apps/lcode-cli/packages/lemon-video-studio-plugin",
      "packages/lemon-video-studio-plugin",
      "../lemon-video-studio-plugin",
      "../../lemon-video-studio-plugin",
      "../../../lemon-video-studio-plugin",
    ],
    requiredSeedPaths: [
      "commands/video-studio.md",
      "skills/video-studio/SKILL.md",
      "scripts/video-studio.mjs",
    ],
  },
  {
    defaultEnabled: true,
    name: "plugin-creator",
    version: "0.1.0",
    listing: {
      author: {
        name: "Lemon",
      },
      category: "utilities",
      displayName: "Plugin Creator",
      displayName_i18n: {
        "zh-CN": "插件创建器",
      },
      description_i18n: {
        "zh-CN": "创建、实现与校验 LCode 插件，通过本地开发来源安装、试用和更新。",
      },
    },
    rootCandidates: [
      "apps/lcode-cli/packages/plugin-creator-plugin",
      "packages/plugin-creator-plugin",
      "../plugin-creator-plugin",
      "../../plugin-creator-plugin",
      "../../../plugin-creator-plugin",
    ],
    requiredSeedPaths: [
      "README.md",
      "NOTICE.md",
      "LICENSE",
      "commands/create-plugin.md",
      "skills/plugin-creator/SKILL.md",
      "skills/plugin-creator/scripts/create-basic-plugin.mjs",
      "skills/plugin-creator/scripts/marketplace-files.mjs",
      "skills/plugin-creator/scripts/scaffold-files.mjs",
      "skills/plugin-creator/scripts/upsert-dev-marketplace.mjs",
      "skills/plugin-creator/scripts/validate-plugin.mjs",
      "skills/plugin-creator/references/plugin-json-spec.md",
      "skills/plugin-creator/references/installing-and-updating.md",
      "skills/plugin-creator/references/testing.md",
    ],
  },
  {
    defaultEnabled: true,
    name: "skill-creator",
    version: "0.1.0",
    listing: {
      author: {
        name: "Lemon",
      },
      category: "utilities",
      displayName: "Skill Creator",
      displayName_i18n: {
        "zh-CN": "技能创建器",
      },
      description_i18n: {
        "zh-CN": "创建、改进和验证 LCode 技能，结合实际提示词试用及反馈迭代。",
      },
    },
    rootCandidates: [
      "apps/lcode-cli/packages/skill-creator-plugin",
      "packages/skill-creator-plugin",
      "../skill-creator-plugin",
      "../../skill-creator-plugin",
      "../../../skill-creator-plugin",
    ],
    requiredSeedPaths: [
      "README.md",
      "NOTICE.md",
      "LICENSE",
      "commands/create-skill.md",
      "skills/skill-creator/SKILL.md",
      "skills/skill-creator/scripts/skill-files.mjs",
      "skills/skill-creator/scripts/init-skill.mjs",
      "skills/skill-creator/scripts/skill-frontmatter.mjs",
      "skills/skill-creator/scripts/validate-skill.mjs",
      "skills/skill-creator/scripts/validate-evals.mjs",
      "skills/skill-creator/references/authoring.md",
      "skills/skill-creator/references/testing.md",
    ],
  },
];
