import { useState } from "react";
import { projectContextForDefinition, type ProjectDefinition } from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Textarea } from "@/components/ui/textarea.js";

export function CombinationRuleEditor({ project }: { project: ProjectDefinition }) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const { mutateProject, refresh } = useSettings(useBaseWorkspaceServices());
  const context = projectContextForDefinition(project, {
    workspacePath: project.primaryFolderPath,
    workspaceIdentity: project.workspaceIdentity,
  });
  const [draft, setDraft] = useState<{
    text: string;
    memberIds: string[];
    revision: number;
    operationId: string;
  }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    try {
      const result = await mutateProject({
        type: "setCombinationRule",
        projectId: project.id,
        expectedRevision: draft.revision,
        operationId: draft.operationId,
        content: draft.text,
        memberIds: draft.memberIds,
      });
      if (result.status !== "applied") {
        await refresh();
        throw new Error(result.reason ?? result.status);
      }
      setDraft(undefined);
      setError("");
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-3 space-y-2 rounded-xl border border-card-border bg-card px-4 py-3">
      <h3 className="text-ui-sm font-semibold">
        {t("combinationRule")} · {project.name}
      </h3>
      <p className="text-ui-sm text-foreground-subtle">{t("combinationRuleHint")}</p>
      {project.combinationRule && !context.combinationRule && (
        <p role="status" className="text-ui-xs">
          {t("ruleMembersChanged")}
        </p>
      )}
      {draft ? (
        <>
          <Textarea
            aria-label={t("combinationRule")}
            disabled={busy}
            maxLength={8192}
            value={draft.text}
            onChange={(e) =>
              setDraft({ ...draft, text: e.target.value, operationId: crypto.randomUUID() })
            }
          />
          <fieldset disabled={busy} className="space-y-1 text-ui-sm">
            <legend>{t("requiredRuleMembers")}</legend>
            {context.members.map((m) => (
              <label key={m.memberId} className="flex items-center gap-2 wrap-anywhere">
                <input
                  type="checkbox"
                  checked={draft.memberIds.includes(m.memberId)}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      operationId: crypto.randomUUID(),
                      memberIds: e.target.checked
                        ? [...draft.memberIds, m.memberId]
                        : draft.memberIds.filter((id) => id !== m.memberId),
                    })
                  }
                />
                {m.label || m.workspacePath} ·{" "}
                {m.source?.kind === "remote"
                  ? m.source.deviceId
                  : (m.workspaceIdentity ?? t("localEnvironment"))}
              </label>
            ))}
          </fieldset>
          {project.combinationRule && (
            <p className="text-ui-xs text-foreground-subtle">{t("clearRuleHint")}</p>
          )}
          <Button
            size="sm"
            disabled={busy || (!!draft.text.trim() && !draft.memberIds.length)}
            onClick={() => void save()}
          >
            {t("saveRules")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
              setError("");
            }}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        </>
      ) : (
        <>
          {project.combinationRule && (
            <pre className="whitespace-pre-wrap wrap-anywhere text-ui-sm">
              {project.combinationRule.content}
            </pre>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const availableIds = new Set(context.members.map((m) => m.memberId));
              // 成员变更导致旧规则失效时，保留仍存在的原成员勾选，避免用户全部重选。
              const retainedIds = project.combinationRule
                ? project.combinationRule.members
                    .map((m) => m.id)
                    .filter((id) => availableIds.has(id))
                : [];
              setDraft({
                text: project.combinationRule?.content ?? "",
                memberIds: context.combinationRule
                  ? project.combinationRule!.members.map((m) => m.id)
                  : project.combinationRule
                    ? retainedIds
                    : context.members.map((m) => m.memberId),
                revision: context.revision,
                operationId: crypto.randomUUID(),
              });
            }}
          >
            {t("editRules")}
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-ui-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
