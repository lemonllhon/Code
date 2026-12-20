import type { ModelSelectionView } from "@lcode/services";
import type {
  CreateTeamRoomMemberInput,
  ModelSelection,
  ParseQuickTeamModelCandidate,
  ParseQuickTeamProjectCandidate,
  TeamMember,
  TeamRoomProjectBinding,
  TeamWorkspaceIsolation,
} from "@lcode/shared";

export interface TeamRoleTemplate {
  readonly roleName: string;
  readonly displayName: string;
  readonly avatar: string;
  readonly color: string;
  readonly readOnly: boolean;
  readonly isAdmin?: boolean;
  readonly systemPrompt?: string;
  readonly defaultModelSelection?: ModelSelection;
  readonly skills?: readonly string[];
}

export const BUILTIN_TEAM_ROLE_TEMPLATES: readonly TeamRoleTemplate[] = [
  {
    roleName: "chief",
    displayName: "Chief",
    avatar: "C",
    color: "blue",
    readOnly: false,
    isAdmin: true,
  },
  {
    roleName: "architect",
    displayName: "系统架构师",
    avatar: "架",
    color: "purple",
    readOnly: true,
  },
  {
    roleName: "backend",
    displayName: "后端工程师",
    avatar: "后",
    color: "emerald",
    readOnly: false,
  },
  { roleName: "frontend", displayName: "前端工程师", avatar: "前", color: "cyan", readOnly: false },
  {
    roleName: "reviewer",
    displayName: "代码审查专家",
    avatar: "审",
    color: "orange",
    readOnly: true,
  },
  { roleName: "tester", displayName: "测试工程师", avatar: "测", color: "pink", readOnly: false },
  {
    roleName: "ui_designer",
    displayName: "UI/UX 设计师",
    avatar: "设",
    color: "rose",
    readOnly: true,
  },
  {
    roleName: "database",
    displayName: "数据库专家",
    avatar: "库",
    color: "indigo",
    readOnly: false,
  },
  {
    roleName: "devops",
    displayName: "DevOps 工程师",
    avatar: "运",
    color: "slate",
    readOnly: false,
  },
  {
    roleName: "product_manager",
    displayName: "产品经理",
    avatar: "产",
    color: "amber",
    readOnly: true,
  },
  { roleName: "writer", displayName: "写手", avatar: "写", color: "amber", readOnly: false },
];

export interface TeamModelOption {
  readonly key: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly modelId: string;
  readonly modelName: string;
  readonly label: string;
}

export function flattenModelSelectionView(view?: ModelSelectionView | null): TeamModelOption[] {
  if (!view?.providers?.length) return [];
  const options: TeamModelOption[] = [];
  for (const provider of view.providers) {
    const providerName = provider.providerName ?? provider.providerId;
    for (const model of provider.models) {
      const modelName = model.modelId;
      options.push({
        key: `${provider.providerId}::${model.modelId}`,
        providerId: provider.providerId,
        providerName,
        modelId: model.modelId,
        modelName,
        label: `${providerName} / ${modelName}`,
      });
    }
  }
  return options;
}

export function toQuickModelCandidates(
  options: readonly TeamModelOption[],
): ParseQuickTeamModelCandidate[] {
  return options.map((opt) => ({
    providerId: opt.providerId,
    providerName: opt.providerName,
    modelId: opt.modelId,
    modelName: opt.modelName,
  }));
}

export function encodeModelSelectionKey(selection?: ModelSelection): string {
  return selection ? `${selection.providerId}::${selection.modelId}` : "";
}

export function decodeModelSelectionKey(
  key: string,
  reasoningLevel?: string,
): ModelSelection | undefined {
  if (!key) return undefined;
  const sep = key.indexOf("::");
  if (sep <= 0) return undefined;
  const providerId = key.slice(0, sep);
  const modelId = key.slice(sep + 2);
  if (!providerId || !modelId) return undefined;
  return {
    providerId,
    modelId,
    ...(reasoningLevel ? { options: { reasoningLevel } } : {}),
  };
}

export function formatShortModelLabel(
  selection: ModelSelection | undefined,
  options: readonly TeamModelOption[],
  fallbackLabel: string,
): string {
  if (!selection) return fallbackLabel;
  const hit = options.find(
    (opt) => opt.providerId === selection.providerId && opt.modelId === selection.modelId,
  );
  const base = hit ? hit.modelName : selection.modelId;
  const reasoning = selection.options?.reasoningLevel;
  return reasoning ? `${base} · ${reasoning}` : base;
}

export function buildProjectBindingFromCandidate(
  candidate: ParseQuickTeamProjectCandidate | undefined,
  isolation: TeamWorkspaceIsolation,
): TeamRoomProjectBinding | null {
  if (!candidate) return null;
  return {
    workspaceKey: candidate.workspaceKey,
    workspacePath: candidate.workspacePath,
    ...(candidate.workspaceIdentity ? { workspaceIdentity: candidate.workspaceIdentity } : {}),
    ...(candidate.remoteSessionId ? { remoteSessionId: candidate.remoteSessionId } : {}),
    projectLabel: candidate.label,
    isolation,
  };
}

export function memberInputFromTemplate(
  tpl: TeamRoleTemplate,
  defaultModel?: ModelSelection,
): CreateTeamRoomMemberInput {
  const model = tpl.defaultModelSelection ?? defaultModel;
  return {
    roleName: tpl.roleName,
    displayName: tpl.displayName,
    avatar: tpl.avatar,
    color: tpl.color,
    readOnly: tpl.readOnly,
    isAdmin: Boolean(tpl.isAdmin),
    ...(tpl.systemPrompt ? { systemPrompt: tpl.systemPrompt } : {}),
    ...(model ? { modelSelection: model } : {}),
    ...(tpl.skills?.length ? { skills: [...tpl.skills] } : {}),
  };
}

let clientIdCounter = 0;
export function nextClientTempId(prefix: string): string {
  clientIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${clientIdCounter.toString(36)}`;
}

export function memberStatusNeedsAttention(member: TeamMember): boolean {
  return (
    member.status === "rate_limited" ||
    member.status === "awaiting_approval" ||
    member.status === "failed"
  );
}
