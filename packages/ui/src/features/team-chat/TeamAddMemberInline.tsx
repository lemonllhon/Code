import { useState } from "react";
import type { CreateTeamRoomMemberInput, TeamMember } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { OptionSelect } from "@/components/ui/option-select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamModelSelect } from "./TeamModelSelect.js";
import {
  BUILTIN_TEAM_ROLE_TEMPLATES,
  decodeModelSelectionKey,
  memberInputFromTemplate,
  type TeamModelOption,
  type TeamRoleTemplate,
} from "./teamChatModels.js";

export function TeamAddMemberInline({
  existingMembers,
  extraRoles,
  modelOptions,
  onAdd,
  onClose,
}: {
  existingMembers: readonly TeamMember[];
  extraRoles: readonly TeamRoleTemplate[];
  modelOptions: readonly TeamModelOption[];
  onAdd: (member: CreateTeamRoomMemberInput) => Promise<void>;
  onClose: () => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });

  const allTemplates = [
    ...BUILTIN_TEAM_ROLE_TEMPLATES,
    ...extraRoles.filter(
      (ext) => !BUILTIN_TEAM_ROLE_TEMPLATES.some((b) => b.roleName === ext.roleName),
    ),
  ].filter((tpl) => !existingMembers.some((m) => m.roleName === tpl.roleName));

  const [selectedRole, setSelectedRole] = useState<string>(
    allTemplates[0]?.roleName ?? "__custom__",
  );
  const [customName, setCustomName] = useState("");
  const [customReadOnly, setCustomReadOnly] = useState(false);
  const [modelKey, setModelKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async () => {
    if (submitting) return;
    const selection = decodeModelSelectionKey(modelKey, undefined, modelOptions);
    let member: CreateTeamRoomMemberInput | null = null;
    if (selectedRole === "__custom__") {
      const trimmed = customName.trim();
      if (!trimmed) return;
      const slug = trimmed.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, "_");
      member = {
        roleName: slug || `custom_${existingMembers.length + 1}`,
        displayName: trimmed,
        avatar: trimmed.slice(0, 1),
        color: "indigo",
        readOnly: customReadOnly,
        isAdmin: false,
        ...(selection ? { modelSelection: selection } : {}),
        skills: [],
      };
    } else {
      const tpl = allTemplates.find((item) => item.roleName === selectedRole);
      if (!tpl) return;
      member = memberInputFromTemplate(tpl, selection ?? tpl.defaultModelSelection);
    }
    setSubmitting(true);
    try {
      await onAdd(member);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-testid="team-add-member-form"
      className="flex flex-col gap-2 rounded-xl border border-input-border-focused/40 bg-background/85 p-2.5"
    >
      <OptionSelect
        testId="team-add-member-role-select"
        label={t("teamChat.builder.roleBankTitle")}
        size="sm"
        value={selectedRole}
        onChange={setSelectedRole}
        options={[
          ...allTemplates.map((tpl) => ({
            value: tpl.roleName,
            label: `${tpl.displayName} (${tpl.roleName})`,
          })),
          { value: "__custom__", label: t("teamChat.builder.addCustomRole") },
        ]}
        className="h-8 w-full rounded-lg text-ui-xs"
      />

      {selectedRole === "__custom__" ? (
        <div className="flex flex-col gap-1.5">
          <Input
            data-testid="team-add-member-custom-name"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            placeholder={t("teamChat.builder.customRoleName")}
            className="h-7 text-ui-xs"
          />
          <label className="flex items-center gap-1.5 text-ui-xs text-foreground">
            <input
              type="checkbox"
              checked={customReadOnly}
              onChange={(e) => setCustomReadOnly(e.target.checked)}
              className="accent-brand"
            />
            {t("teamChat.builder.customRoleReadOnly")}
          </label>
        </div>
      ) : null}

      <TeamModelSelect
        testId="team-add-member-model-select"
        ariaLabel={t("teamChat.builder.modelLabel")}
        size="sm"
        align="end"
        value={modelKey}
        modelOptions={modelOptions}
        emptyLabel={t("teamChat.builder.modelDefault")}
        onChange={setModelKey}
        className="w-full"
      />

      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onClose} className="h-7 px-2 text-ui-xs">
          {t("teamChat.hub.confirmCancel")}
        </Button>
        <Button
          size="sm"
          data-testid="team-add-member-confirm-btn"
          disabled={submitting || (selectedRole === "__custom__" && !customName.trim())}
          onClick={() => void handleConfirm()}
          className="h-7 px-2.5 text-ui-xs"
        >
          {t("teamChat.room.addMemberConfirm")}
        </Button>
      </div>
    </div>
  );
}
