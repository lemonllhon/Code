import { useState } from "react";
import type { IModelSelectionService, ModelSelectionView } from "@lcode/services";
import {
  promptGroupKey,
  type PromptEntry,
  type PromptGroup,
  type PromptLibraryChange,
  type PromptPlan,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function PromptSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ label: string; value: string; disabled?: boolean }>;
  onChange(value: string): void;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-ui-sm text-foreground-subtle">
      {label}
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-8 min-w-0 max-w-full rounded-lg border border-input-border bg-input px-2 text-ui-base text-foreground focus-visible:border-input-border-focused"
      >
        {options.map((item) => (
          <option key={item.value} value={item.value} disabled={item.disabled}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

interface MutationProps {
  mutate(change: PromptLibraryChange): Promise<boolean>;
  pending: boolean;
}
const modelKey = (selection: { providerId: string; modelId: string }) =>
  JSON.stringify([selection.providerId, selection.modelId]);

function PlanEditor({
  plan,
  prompt,
  project,
  view,
  mutate,
  pending,
  close,
}: MutationProps & {
  plan?: PromptPlan;
  prompt: PromptEntry;
  project: string;
  view?: ModelSelectionView;
  close?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [name, setName] = useState(plan?.title ?? "");
  const [model, setModel] = useState(plan ? modelKey(plan.selection) : "");
  const [version, setVersion] = useState(String(plan?.version ?? ""));
  const options =
    view?.providers.flatMap((provider) =>
      provider.models.map((entry) => {
        const selection = { providerId: provider.providerId, modelId: entry.modelId };
        const connection = provider.config.access?.type === "oauth-account" ? "OAuth" : "API";
        return {
          selection,
          value: modelKey(selection),
          label: `${provider.providerName ?? provider.providerId} · ${connection} · ${entry.modelId}`,
        };
      }),
    ) ?? [];
  const selected = options.find((item) => item.value === model)?.selection;
  const versions = prompt.versions.map((item) => ({
    value: String(item.version),
    label: intl.formatMessage({ id: "settings.prompts.version" }, { version: item.version }),
  }));

  return (
    <form
      className="min-w-0 space-y-2 rounded-xl border border-border p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!selected || !name.trim()) return;
        if (
          await mutate({
            kind: "savePlan",
            id: plan?.id,
            project,
            promptId: prompt.id,
            title: name,
            selection: selected,
            version: version ? Number(version) : null,
            makeDefault: plan?.isDefault ?? false,
          })
        )
          close?.();
      }}
    >
      <label className="block space-y-1 text-ui-sm">
        {t("planName")}
        <Input
          maxLength={160}
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <PromptSelect
        label={t("model")}
        value={model}
        onChange={setModel}
        options={[
          { value: "", label: t("chooseModel"), disabled: true },
          ...(model && !selected
            ? [{ value: model, label: t("modelUnavailable"), disabled: true }]
            : []),
          ...options,
        ]}
      />
      <PromptSelect
        label={t("versions")}
        value={version}
        onChange={setVersion}
        options={[{ value: "", label: t("latest") }, ...versions]}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!selected || pending || !name.trim()}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        {plan && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => void mutate({ kind: "deletePlan", id: plan.id })}
          >
            {t("removePlan")}
          </Button>
        )}
        {close && (
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        )}
      </div>
    </form>
  );
}

export function PromptEntryEditor({
  prompt,
  project,
  group,
  groups,
  onDone,
  plans,
  modelService,
  mutate,
  pending,
}: MutationProps & {
  prompt?: PromptEntry;
  project: string;
  group: PromptGroup;
  groups: PromptGroup[];
  onDone(): void;
  plans: PromptPlan[];
  modelService?: IModelSelectionService;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [title, setTitle] = useState(prompt?.title ?? "");
  const [groupKey, setGroupKey] = useState(() => promptGroupKey(group));
  const [draft, setDraft] = useState(prompt?.versions.at(-1)?.content ?? "");
  const [revision, setRevision] = useState("");
  const [adding, setAdding] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const modelState = useModelSelectionServiceView(modelService, Boolean(prompt && project)).state;
  const view = modelState.status === "ready" ? modelState.view : undefined;
  const picked = prompt?.versions.find((item) => String(item.version) === revision);
  const nextGroup = groups.find((item) => promptGroupKey(item) === groupKey);
  const changed =
    !prompt ||
    prompt.title !== title ||
    groupKey !== promptGroupKey(group) ||
    prompt.versions.at(-1)?.content !== draft;
  const canSave = changed && !pending && !picked && title.trim() && draft.trim() && nextGroup;

  return (
    <section className="min-w-0 space-y-4">
      <form
        className="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSave) return;
          if (
            await mutate({
              kind: "savePrompt",
              id: prompt?.id,
              title,
              folders: nextGroup!.folders,
              content: draft,
              project: nextGroup!.project,
            })
          )
            onDone();
        }}
      >
        <label className="block space-y-1 text-ui-sm">
          {t("titleLabel")}
          <Input
            required
            value={title}
            maxLength={160}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        <PromptSelect
          label={t("group")}
          value={groupKey}
          onChange={setGroupKey}
          options={groups.map((item) => ({
            value: promptGroupKey(item),
            label: item.folders.join(" / ") || t("ungrouped"),
          }))}
        />
        {prompt && (
          <PromptSelect
            label={t("versions")}
            value={revision}
            onChange={setRevision}
            options={[
              { value: "", label: t("useLatest") },
              ...[...prompt.versions].reverse().map((item) => ({
                value: String(item.version),
                label: intl.formatMessage(
                  { id: "settings.prompts.version" },
                  { version: item.version },
                ),
              })),
            ]}
          />
        )}
        <label className="block space-y-1 text-ui-sm">
          {t("content")}
          <Textarea
            value={picked?.content ?? draft}
            readOnly={Boolean(picked)}
            maxLength={32768}
            className="min-h-48 rounded-lg font-mono"
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={!canSave}>
            {intl.formatMessage({ id: "common.save" })}
          </Button>
          {prompt && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => setConfirmArchive(true)}
            >
              {t("deletePrompt")}
            </Button>
          )}
        </div>
      </form>
      {confirmArchive && prompt && (
        <div className="space-y-2 rounded-xl border border-border p-3">
          <p className="text-ui-sm">{t("confirmArchive")}</p>
          <Button
            size="sm"
            variant="destructive"
            disabled={pending}
            onClick={async () => {
              if (await mutate({ kind: "archivePrompt", id: prompt.id })) onDone();
            }}
          >
            {t("deletePrompt")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmArchive(false)}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
        </div>
      )}
      {prompt && (
        <section className="space-y-2 border-t border-border pt-3">
          <h4 className="text-ui-base font-medium">{t("plans")}</h4>
          {project ? (
            <>
              {plans
                .filter((plan) => plan.project === project)
                .map((plan) => (
                  <PlanEditor
                    key={`${plan.id}:${plan.isDefault}`}
                    plan={plan}
                    prompt={prompt}
                    project={project}
                    view={view}
                    mutate={mutate}
                    pending={pending}
                  />
                ))}
              {adding ? (
                <PlanEditor
                  prompt={prompt}
                  project={project}
                  view={view}
                  mutate={mutate}
                  pending={pending}
                  close={() => setAdding(false)}
                />
              ) : (
                <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                  {t("addPlan")}
                </Button>
              )}
            </>
          ) : (
            <>
              <p className="text-ui-sm text-foreground-subtle">{t("appearanceInProject")}</p>
              <ul className="space-y-1">
                {plans.map((plan) => (
                  <li key={plan.id} className="break-all text-ui-sm">
                    {plan.title} · {plan.project}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </section>
  );
}
