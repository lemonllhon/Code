import type { ProviderConfigObject } from "@lcode/provider";
import type { ModelSelectionView } from "@lcode/services";
import type {
  CreateTeamRoomMemberInput,
  ModelBilling,
  ModelSelection,
  ParseQuickTeamModelCandidate,
  ParseQuickTeamProjectCandidate,
  TeamMember,
  TeamRoomProjectBinding,
  TeamWorkspaceIsolation,
} from "@lcode/shared";
import { shouldShowModelVisionBadge } from "@/features/settings/providers/model/modelVisionBadge.js";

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
  readonly providerLogo?: ProviderConfigObject["logo"] | null;
  readonly providerChannelId?: string;
  readonly modelId: string;
  readonly modelName: string;
  readonly displayName?: string;
  readonly billing?: ModelBilling;
  readonly supportsVisionInput?: boolean;
  readonly label: string;
  readonly reasoningLevels: readonly string[];
  readonly defaultReasoningLevel?: string;
  readonly defaultSpeed?: string;
}

function resolveProviderChannelId(
  providerId: string,
  access: ProviderConfigObject["access"],
): string | undefined {
  if (access?.type === "oauth-account") return access.channelId;
  if (providerId.startsWith("oauth:")) return providerId.slice("oauth:".length);
  return undefined;
}

export function flattenModelSelectionView(view?: ModelSelectionView | null): TeamModelOption[] {
  if (!view?.providers?.length) return [];
  const options: TeamModelOption[] = [];
  for (const provider of view.providers) {
    const providerName = provider.providerName ?? provider.providerId;
    const providerLogo = provider.config?.logo ?? null;
    const providerChannelId = resolveProviderChannelId(
      provider.providerId,
      provider.config?.access,
    );
    for (const model of provider.models) {
      const modelName = model.modelId;
      const displayName = model.catalog?.name?.trim() || model.modelId;
      const reasoningLevels = model.config?.optionSpecs?.reasoningLevel?.values ?? [];
      const defaultReasoningLevel = reasoningLevels.at(-1);
      const speedValues = model.config?.optionSpecs?.speed?.values ?? [];
      const defaultSpeed =
        speedValues.find((v) => v === "standard" || v === "default") ?? speedValues[0];
      const supportsVisionInput = shouldShowModelVisionBadge(
        model.modelId,
        model.config?.properties?.inputFormat?.supportsImage,
        provider.config?.access,
      );
      options.push({
        key: `${provider.providerId}::${model.modelId}`,
        providerId: provider.providerId,
        providerName,
        ...(providerLogo ? { providerLogo } : {}),
        ...(providerChannelId ? { providerChannelId } : {}),
        modelId: model.modelId,
        modelName,
        displayName,
        ...(model.catalog?.billing ? { billing: model.catalog.billing } : {}),
        ...(supportsVisionInput ? { supportsVisionInput: true } : {}),
        label: `${providerName} / ${modelName}`,
        reasoningLevels,
        ...(defaultReasoningLevel ? { defaultReasoningLevel } : {}),
        ...(defaultSpeed ? { defaultSpeed } : {}),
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

export function findTeamModelOption(
  selection: ModelSelection | undefined,
  options?: readonly TeamModelOption[],
): TeamModelOption | undefined {
  if (!selection || !options?.length) return undefined;
  return options.find(
    (opt) => opt.providerId === selection.providerId && opt.modelId === selection.modelId,
  );
}

export function ensureCompleteModelSelection(
  selection: ModelSelection | undefined,
  options?: readonly TeamModelOption[],
): ModelSelection | undefined {
  if (!selection) return undefined;
  const hit = findTeamModelOption(selection, options);
  if (!hit) return selection;
  const currentReasoning = selection.options?.reasoningLevel;
  const reasoningLevel =
    currentReasoning && hit.reasoningLevels.includes(currentReasoning)
      ? currentReasoning
      : hit.defaultReasoningLevel;
  const speed = selection.options?.speed ?? hit.defaultSpeed;
  if (!reasoningLevel && !speed) return selection;
  return {
    ...selection,
    options: {
      ...selection.options,
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(speed ? { speed } : {}),
    },
  };
}

export function decodeModelSelectionKey(
  key: string,
  reasoningLevel?: string,
  options?: readonly TeamModelOption[],
): ModelSelection | undefined {
  if (!key) return undefined;
  const sep = key.indexOf("::");
  if (sep <= 0) return undefined;
  const providerId = key.slice(0, sep);
  const modelId = key.slice(sep + 2);
  if (!providerId || !modelId) return undefined;
  const hit = options?.find((opt) => opt.key === key);
  const resolvedReasoning =
    reasoningLevel && (!hit?.reasoningLevels.length || hit.reasoningLevels.includes(reasoningLevel))
      ? reasoningLevel
      : hit?.defaultReasoningLevel;
  const resolvedSpeed = hit?.defaultSpeed;
  return {
    providerId,
    modelId,
    ...(resolvedReasoning || resolvedSpeed
      ? {
          options: {
            ...(resolvedReasoning ? { reasoningLevel: resolvedReasoning } : {}),
            ...(resolvedSpeed ? { speed: resolvedSpeed } : {}),
          },
        }
      : {}),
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

export function formatFriendlySenderModel(
  rawSenderModel: string | undefined,
  options: readonly TeamModelOption[],
): string | undefined {
  if (!rawSenderModel) return undefined;
  const slashIdx = rawSenderModel.indexOf("/");
  if (slashIdx > 0) {
    const providerId = rawSenderModel.slice(0, slashIdx);
    const modelId = rawSenderModel.slice(slashIdx + 1);
    const hit = options.find((opt) => opt.providerId === providerId && opt.modelId === modelId);
    if (hit) return hit.label;
    const providerHit = options.find((opt) => opt.providerId === providerId);
    if (providerHit) return `${providerHit.providerName} / ${modelId}`;
    return `${providerId.replace(/^oauth:/, "")} / ${modelId}`;
  }
  return rawSenderModel;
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
