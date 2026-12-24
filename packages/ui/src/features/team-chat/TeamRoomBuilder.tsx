import { useState } from "react";
import { ArrowLeft, Plus } from "lucide-react";
import type {
  CreateTeamRoomInput,
  CreateTeamRoomMemberInput,
  ModelSelection,
  ParseQuickTeamProjectCandidate,
  TeamWorkspaceIsolation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamBuilderMemberCard } from "./TeamBuilderMemberCard.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import {
  BUILTIN_TEAM_ROLE_TEMPLATES,
  buildProjectBindingFromCandidate,
  memberInputFromTemplate,
  type TeamModelOption,
  type TeamRoleTemplate,
} from "./teamChatModels.js";

import type { TeamSkillOption } from "./useTeamChatCatalogs.js";

export interface TeamRoomBuilderProps {
  projects: readonly ParseQuickTeamProjectCandidate[];
  extraRoles?: readonly TeamRoleTemplate[];
  availableSkills?: readonly TeamSkillOption[];
  modelOptions: readonly TeamModelOption[];
  defaultModelSelection?: ModelSelection;
  initialProjectKey?: string;
  onCancel: () => void;
  onCreate: (input: CreateTeamRoomInput) => Promise<void>;
}

export function TeamRoomBuilder({
  projects,
  extraRoles = [],
  availableSkills = [],
  modelOptions,
  defaultModelSelection,
  initialProjectKey,
  onCancel,
  onCreate,
}: TeamRoomBuilderProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });

  const allTemplates = [
    ...BUILTIN_TEAM_ROLE_TEMPLATES,
    ...extraRoles.filter(
      (ext) => !BUILTIN_TEAM_ROLE_TEMPLATES.some((b) => b.roleName === ext.roleName),
    ),
  ];

  const [roomName, setRoomName] = useState("");
  const [projectKey, setProjectKey] = useState(
    initialProjectKey ?? projects[0]?.workspaceKey ?? "",
  );
  const [isolation, setIsolation] = useState<TeamWorkspaceIsolation>("shared");
  const [initialPrompt, setInitialPrompt] = useState("");
  const [members, setMembers] = useState<CreateTeamRoomMemberInput[]>(() => [
    memberInputFromTemplate(BUILTIN_TEAM_ROLE_TEMPLATES[0]!, defaultModelSelection),
    memberInputFromTemplate(BUILTIN_TEAM_ROLE_TEMPLATES[2]!, defaultModelSelection),
    memberInputFromTemplate(BUILTIN_TEAM_ROLE_TEMPLATES[3]!, defaultModelSelection),
    memberInputFromTemplate(BUILTIN_TEAM_ROLE_TEMPLATES[4]!, defaultModelSelection),
  ]);
  const [showCustomRoleForm, setShowCustomRoleForm] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customPrompt, setCustomPrompt] = useState("");
  const [customReadOnly, setCustomReadOnly] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const toggleTemplateRole = (tpl: TeamRoleTemplate) => {
    setMembers((prev) => {
      const exists = prev.some((m) => m.roleName === tpl.roleName);
      if (exists) {
        if (tpl.isAdmin && prev.length <= 1) return prev;
        return prev.filter((m) => m.roleName !== tpl.roleName);
      }
      return [...prev, memberInputFromTemplate(tpl, defaultModelSelection)];
    });
  };

  const handleAddCustomRole = () => {
    const trimmed = customName.trim();
    if (!trimmed) return;
    const roleSlug = trimmed.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, "_");
    setMembers((prev) => [
      ...prev,
      {
        roleName: roleSlug || `custom_${prev.length + 1}`,
        displayName: trimmed,
        avatar: trimmed.slice(0, 1),
        color: "indigo",
        readOnly: customReadOnly,
        isAdmin: false,
        ...(customPrompt.trim() ? { systemPrompt: customPrompt.trim() } : {}),
        ...(defaultModelSelection ? { modelSelection: defaultModelSelection } : {}),
        skills: [],
      },
    ]);
    setCustomName("");
    setCustomPrompt("");
    setCustomReadOnly(false);
    setShowCustomRoleForm(false);
  };

  const updateMember = (
    idx: number,
    updater: (member: CreateTeamRoomMemberInput) => CreateTeamRoomMemberInput,
  ) => {
    setMembers((prev) => prev.map((m, i) => (i === idx ? updater(m) : m)));
  };

  const handleSubmit = async () => {
    if (submitting || members.length === 0) return;
    setSubmitting(true);
    try {
      const candidate = projects.find((p) => p.workspaceKey === projectKey);
      const project = buildProjectBindingFromCandidate(candidate, isolation);
      const fallbackName = candidate
        ? `${candidate.label} 协作小队`
        : t("teamChat.hub.presetContentTitle");
      await onCreate({
        name: roomName.trim() || fallbackName,
        project,
        members,
        ...(initialPrompt.trim() ? { initialPrompt: initialPrompt.trim() } : {}),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="team-chat-builder"
      className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-5 md:px-6 md:py-6"
    >
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel} className="gap-1.5">
          <ArrowLeft className="size-4" />
          {t("teamChat.builder.backToHub")}
        </Button>
        <h1 className="text-ui-lg font-semibold text-foreground">{t("teamChat.builder.title")}</h1>
        <Button
          size="sm"
          data-testid="team-builder-create-btn"
          disabled={submitting || members.length === 0}
          onClick={() => void handleSubmit()}
        >
          {t("teamChat.builder.createBtn")}
        </Button>
      </div>

      <section className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-surface-subtle/50 p-4 md:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-ui-xs font-medium text-foreground-muted">
            {t("teamChat.builder.roomName")}
          </span>
          <Input
            data-testid="team-builder-name-input"
            value={roomName}
            onChange={(e) => setRoomName(e.target.value)}
            placeholder={t("teamChat.builder.roomNamePlaceholder")}
            className="text-ui-sm"
          />
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-ui-xs font-medium text-foreground-muted">
            {t("teamChat.builder.projectLabel")}
          </span>
          <OptionSelect
            testId="team-builder-project-select"
            label={t("teamChat.builder.projectLabel")}
            value={projectKey}
            onChange={setProjectKey}
            options={[
              { value: "", label: t("teamChat.builder.projectFreeOption") },
              ...projects.map((p) => ({ value: p.workspaceKey, label: p.label })),
            ]}
            className="h-9 w-full rounded-lg text-ui-sm"
          />
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-ui-xs font-medium text-foreground-muted">
            {t("teamChat.builder.isolationLabel")}
          </span>
          <OptionSelect
            testId="team-builder-isolation-select"
            label={t("teamChat.builder.isolationLabel")}
            disabled={!projectKey}
            value={isolation}
            onChange={(val) => setIsolation(val as TeamWorkspaceIsolation)}
            options={[
              { value: "shared", label: t("teamChat.builder.isolationShared") },
              { value: "worktree", label: t("teamChat.builder.isolationWorktree") },
            ]}
            className="h-9 w-full rounded-lg text-ui-sm"
          />
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ui-sm font-semibold text-foreground">
            {t("teamChat.builder.roleBankTitle")}
          </h2>
          <Button
            variant="outline"
            size="sm"
            data-testid="team-builder-add-custom-role-toggle"
            onClick={() => setShowCustomRoleForm((v) => !v)}
            className="h-7 gap-1 text-ui-xs"
          >
            <Plus className="size-3.5" />
            {t("teamChat.builder.addCustomRole")}
          </Button>
        </div>

        <div className="flex flex-wrap gap-2">
          {allTemplates.map((tpl) => {
            const active = members.some((m) => m.roleName === tpl.roleName);
            return (
              <button
                key={tpl.roleName}
                type="button"
                data-testid={`team-builder-role-chip-${tpl.roleName}`}
                onClick={() => toggleTemplateRole(tpl)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-ui-xs transition-colors",
                  active
                    ? "border-primary bg-primary/10 font-medium text-foreground"
                    : "border-border bg-background text-foreground-muted hover:bg-surface-hover",
                )}
              >
                <TeamMemberAvatar
                  avatar={tpl.avatar}
                  color={tpl.color}
                  roleName={tpl.roleName}
                  size="xs"
                />
                <span>{tpl.displayName}</span>
                {tpl.readOnly ? (
                  <span className="text-foreground-subtlest">
                    · {t("teamChat.builder.readOnlyBadge")}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {showCustomRoleForm ? (
          <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface-subtle/60 p-3 md:grid-cols-3">
            <Input
              data-testid="team-builder-custom-role-name"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder={t("teamChat.builder.customRoleName")}
              className="text-ui-sm"
            />
            <Input
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
              placeholder={t("teamChat.builder.customRolePrompt")}
              className="text-ui-sm"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-ui-xs text-foreground">
                <input
                  type="checkbox"
                  checked={customReadOnly}
                  onChange={(e) => setCustomReadOnly(e.target.checked)}
                />
                {t("teamChat.builder.customRoleReadOnly")}
              </label>
              <Button
                size="sm"
                data-testid="team-builder-custom-role-confirm"
                onClick={handleAddCustomRole}
              >
                {t("teamChat.builder.customRoleConfirm")}
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border p-4">
        <h2 className="text-ui-sm font-semibold text-foreground">
          {t("teamChat.builder.membersConfigTitle")}
        </h2>
        <div className="flex flex-col gap-2.5">
          {members.map((member, idx) => (
            <TeamBuilderMemberCard
              key={`${member.roleName}_${idx}`}
              member={member}
              canRemove={members.length > 1}
              modelOptions={modelOptions}
              availableSkills={availableSkills}
              onRemove={() => setMembers((prev) => prev.filter((_, i) => i !== idx))}
              onChange={(updater) => updateMember(idx, updater)}
            />
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-1.5">
        <span className="text-ui-xs font-medium text-foreground-muted">
          {t("teamChat.builder.initialPrompt")}
        </span>
        <textarea
          value={initialPrompt}
          onChange={(e) => setInitialPrompt(e.target.value)}
          rows={2}
          placeholder={t("teamChat.builder.initialPromptPlaceholder")}
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-ui-base text-foreground"
        />
      </section>
    </div>
  );
}
