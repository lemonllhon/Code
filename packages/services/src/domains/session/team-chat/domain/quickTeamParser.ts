import type {
  CreateTeamRoomMemberInput,
  ModelSelection,
  ParseQuickTeamInput,
  ParseQuickTeamModelCandidate,
  ParseQuickTeamProjectCandidate,
  QuickTeamDraft,
  TeamRoomProjectBinding,
  TeamWorkspaceIsolation,
} from "@lcode/shared";

interface RoleAliasSpec {
  roleName: string;
  displayName: string;
  avatar: string;
  color: string;
  readOnly: boolean;
  keywords: readonly RegExp[];
  clauseRegex: RegExp;
}

const ROLE_ALIASES: readonly RoleAliasSpec[] = [
  {
    roleName: "architect",
    displayName: "系统架构师",
    avatar: "架",
    color: "purple",
    readOnly: true,
    keywords: [/架构师?|architect/iu],
    clauseRegex: /(?:系统)?架构师?[^，。,；;\n]*/iu,
  },
  {
    roleName: "backend",
    displayName: "后端工程师",
    avatar: "后",
    color: "emerald",
    readOnly: false,
    keywords: [/后端|服务端|接口|backend|api|c\+\+/iu],
    clauseRegex: /(?:后端|服务端|backend)[^，。,；;\n]*/iu,
  },
  {
    roleName: "frontend",
    displayName: "前端工程师",
    avatar: "前",
    color: "cyan",
    readOnly: false,
    keywords: [/前端|页面|界面|程序员|frontend|react|vue/iu],
    clauseRegex: /(?:前端|程序员|frontend)[^，。,；;\n]*/iu,
  },
  {
    roleName: "reviewer",
    displayName: "代码审查专家",
    avatar: "审",
    color: "orange",
    readOnly: true,
    keywords: [/审查|审核|review|安全/iu],
    clauseRegex: /(?:代码)?(?:审查|审核|review)[^，。,；;\n]*/iu,
  },
  {
    roleName: "tester",
    displayName: "测试工程师",
    avatar: "测",
    color: "pink",
    readOnly: false,
    keywords: [/测试|单测|e2e|qa|tester/iu],
    clauseRegex: /(?:测试|单测|e2e|qa)[^，。,；;\n]*/iu,
  },
  {
    roleName: "ui_designer",
    displayName: "UI/UX 设计师",
    avatar: "设",
    color: "rose",
    readOnly: true,
    keywords: [/设计师?|ui\/ux|交互/iu],
    clauseRegex: /(?:ui\/ux|设计)[^，。,；;\n]*/iu,
  },
  {
    roleName: "product_manager",
    displayName: "产品经理",
    avatar: "产",
    color: "amber",
    readOnly: true,
    keywords: [/产品经理|需求分析|pm\b/iu],
    clauseRegex: /(?:产品经理|pm)[^，。,；;\n]*/iu,
  },
  {
    roleName: "writer",
    displayName: "写手",
    avatar: "写",
    color: "amber",
    readOnly: false,
    keywords: [/写手|博客|文章|文案|文档|writer/iu],
    clauseRegex: /(?:写手|文案|writer)[^，。,；;\n]*/iu,
  },
];

const MODEL_FAMILY_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: "claude", pattern: /claude|sonnet|opus|anthropic/iu },
  { name: "gpt", pattern: /gpt|openai|codex/iu },
  { name: "deepseek", pattern: /deepseek|\bds\b/iu },
  { name: "gemini", pattern: /gemini|google/iu },
  { name: "workbuddy", pattern: /workbuddy|hy4/iu },
  { name: "kimi", pattern: /kimi|moonshot/iu },
  { name: "qwen", pattern: /qwen|千问/iu },
];

function findModelForClause(
  clause: string,
  models: readonly ParseQuickTeamModelCandidate[],
): ModelSelection | undefined {
  if (!clause || models.length === 0) return undefined;
  const lower = clause.toLowerCase();
  const direct = models.find(
    (m) =>
      lower.includes(m.modelId.toLowerCase()) ||
      (m.modelName && lower.includes(m.modelName.toLowerCase())),
  );
  if (direct) return { providerId: direct.providerId, modelId: direct.modelId };

  for (const family of MODEL_FAMILY_PATTERNS) {
    if (!family.pattern.test(clause)) continue;
    const hit = models.find((m) =>
      family.pattern.test(`${m.providerId} ${m.providerName} ${m.modelId} ${m.modelName ?? ""}`),
    );
    if (hit) return { providerId: hit.providerId, modelId: hit.modelId };
  }
  return undefined;
}

function matchProject(
  prompt: string,
  projects: readonly ParseQuickTeamProjectCandidate[],
  isolation: TeamWorkspaceIsolation,
): { project: TeamRoomProjectBinding | null; reason: string } {
  if (/不绑(?:定)?(?:项目|代码|仓库)|自由群|先不绑|纯讨论/u.test(prompt)) {
    return { project: null, reason: "已按指令设为自由群（暂不绑定代码项目，随时可挂载）" };
  }
  const lower = prompt.toLowerCase();
  let best: { candidate: ParseQuickTeamProjectCandidate; score: number } | null = null;
  for (const candidate of projects) {
    const label = candidate.label.trim().toLowerCase();
    const pathBase =
      candidate.workspacePath
        .replaceAll("\\", "/")
        .split("/")
        .filter(Boolean)
        .at(-1)
        ?.toLowerCase() ?? "";
    let score = 0;
    if (label.length >= 2 && lower.includes(label)) score += label.length * 4;
    if (pathBase.length >= 2 && lower.includes(pathBase)) score += pathBase.length * 3;
    const tokens = label.split(/[-_\s]+/u).filter((tok) => tok.length >= 3);
    for (const token of tokens) {
      if (lower.includes(token)) score += token.length;
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { candidate, score };
    }
  }
  if (best) {
    const c = best.candidate;
    return {
      project: {
        workspaceKey: c.workspaceKey,
        workspacePath: c.workspacePath,
        ...(c.workspaceIdentity ? { workspaceIdentity: c.workspaceIdentity } : {}),
        ...(c.remoteSessionId ? { remoteSessionId: c.remoteSessionId } : {}),
        projectLabel: c.label,
        isolation,
      },
      reason: `从指令关键词自动命中项目「${c.label}」${c.isRemote ? "（远端工作区）" : ""}`,
    };
  }
  if (/写手|博客|文章|头脑风暴/u.test(prompt) && !/代码|仓库|重构|构建|bug|接口/iu.test(prompt)) {
    return { project: null, reason: "识别为内容/方案讨论场景，推荐先建自由群，随时可挂载项目" };
  }
  if (projects.length === 1) {
    const c = projects[0]!;
    return {
      project: {
        workspaceKey: c.workspaceKey,
        workspacePath: c.workspacePath,
        ...(c.workspaceIdentity ? { workspaceIdentity: c.workspaceIdentity } : {}),
        ...(c.remoteSessionId ? { remoteSessionId: c.remoteSessionId } : {}),
        projectLabel: c.label,
        isolation,
      },
      reason: `默认关联当前活跃项目「${c.label}」`,
    };
  }
  return { project: null, reason: "未命中特定项目名称，可在此下拉绑定项目或以自由群启动" };
}

function buildRoomName(prompt: string, projectLabel?: string): string {
  const compact = prompt
    .replace(/^(?:给|帮我|请|去|在)?\s*/u, "")
    .replace(/[，。,；;！？!?].*$/u, "")
    .trim();
  if (compact.length >= 3 && compact.length <= 24) return compact;
  if (projectLabel) return `${projectLabel} 协作小队`;
  return "团队协作小队";
}

function findExplicitModelForRole(
  prompt: string,
  clauseRegex: RegExp,
  models: readonly ParseQuickTeamModelCandidate[],
): ModelSelection | undefined {
  if (models.length === 0) return undefined;
  const segments = prompt.split(/[，。,；;、\n]+/u);
  for (const segment of segments) {
    const matched = segment.match(clauseRegex)?.[0];
    if (!matched) continue;
    const hit = findModelForClause(matched, models);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * 纯函数解析「一句话快速组队」：自动识别目标项目、隔离方式（Worktree/共享）、
 * 所需角色以及各角色显式提及的具体模型，输出可微调的 QuickTeamDraft。
 */
export function parseQuickTeamPrompt(input: ParseQuickTeamInput): QuickTeamDraft {
  const prompt = input.prompt.trim();
  const isolation: TeamWorkspaceIsolation = /独立分支|隔离分支|worktree|新建分支/iu.test(prompt)
    ? "worktree"
    : "shared";
  const matched = matchProject(prompt, input.projects, isolation);

  const roleCatalogByLower = new Map(
    input.roles.map((r) => [r.roleName.toLowerCase(), r] as const),
  );
  const picked: CreateTeamRoomMemberInput[] = [
    {
      roleName: "chief",
      displayName: "Chief",
      avatar: "C",
      color: "blue",
      readOnly: false,
      isAdmin: true,
      ...(input.defaultModelSelection ? { modelSelection: input.defaultModelSelection } : {}),
    },
  ];
  const seen = new Set<string>(["chief"]);

  for (const spec of ROLE_ALIASES) {
    if (!spec.keywords.some((re) => re.test(prompt))) continue;
    if (seen.has(spec.roleName)) continue;
    seen.add(spec.roleName);
    const catalog = roleCatalogByLower.get(spec.roleName);
    const explicitModel = findExplicitModelForRole(prompt, spec.clauseRegex, input.models);
    const resolvedModel =
      explicitModel ?? catalog?.defaultModelSelection ?? input.defaultModelSelection;
    picked.push({
      roleName: spec.roleName,
      displayName: catalog?.displayName ?? spec.displayName,
      avatar: spec.avatar,
      color: catalog?.color ?? spec.color,
      readOnly: catalog?.readOnly ?? spec.readOnly,
      isAdmin: false,
      ...(resolvedModel ? { modelSelection: resolvedModel } : {}),
      ...(catalog?.skills?.length ? { skills: catalog.skills } : {}),
    });
  }

  for (const custom of input.roles) {
    const key = custom.roleName.toLowerCase();
    if (seen.has(key)) continue;
    const lowerPrompt = prompt.toLowerCase();
    if (
      lowerPrompt.includes(custom.displayName.toLowerCase()) ||
      lowerPrompt.includes(custom.roleName.toLowerCase())
    ) {
      seen.add(key);
      picked.push({
        roleName: custom.roleName,
        displayName: custom.displayName,
        avatar: custom.displayName.slice(0, 1) || "R",
        color: custom.color ?? "indigo",
        readOnly: custom.readOnly ?? false,
        isAdmin: false,
        ...(custom.defaultModelSelection ? { modelSelection: custom.defaultModelSelection } : {}),
        ...(custom.skills?.length ? { skills: custom.skills } : {}),
      });
    }
  }

  if (picked.length === 1) {
    for (const fallbackRole of ["backend", "frontend", "reviewer"] as const) {
      const spec = ROLE_ALIASES.find((r) => r.roleName === fallbackRole)!;
      const catalog = roleCatalogByLower.get(fallbackRole);
      const model = catalog?.defaultModelSelection ?? input.defaultModelSelection;
      picked.push({
        roleName: spec.roleName,
        displayName: catalog?.displayName ?? spec.displayName,
        avatar: spec.avatar,
        color: catalog?.color ?? spec.color,
        readOnly: catalog?.readOnly ?? spec.readOnly,
        isAdmin: false,
        ...(model ? { modelSelection: model } : {}),
        ...(catalog?.skills?.length ? { skills: catalog.skills } : {}),
      });
    }
  }

  return {
    roomName: buildRoomName(prompt, matched.project?.projectLabel),
    project: matched.project,
    projectMatchReason: matched.reason,
    isolation,
    members: picked,
    initialPrompt: prompt,
  };
}
