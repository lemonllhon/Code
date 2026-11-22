import { useId, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { IModelSelectionService, ModelSelectionView } from "@lcode/services";
import type { PromptEntry, PromptLibraryChange, PromptPlan } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { DialogBody, DialogFooter } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { PromptSelect } from "./PromptSelect.js";

const promptFooterClass =
  "flex-row flex-wrap items-center justify-end border-t border-border px-4 py-3 sm:px-6";

function providerLabel(provider: ModelSelectionView["providers"][number]): string {
  const method = provider.config.access?.type === "oauth-account" ? "OAuth" : "API";
  return `${provider.providerName ?? provider.providerId} · ${method}`;
}

interface MutationProps {
  mutate(change: PromptLibraryChange): Promise<boolean>;
  pending: boolean;
}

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
  close(): void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const formId = useId();
  const [name, setName] = useState(plan?.title ?? prompt.title);
  const [providerId, setProviderId] = useState(plan?.selection.providerId ?? "");
  const [modelId, setModelId] = useState(plan?.selection.modelId ?? "");
  const [version, setVersion] = useState(String(plan?.version ?? ""));
  const providers = view?.providers.filter((provider) => provider.models.length) ?? [];
  const provider = providers.find((entry) => entry.providerId === providerId);
  const selectedModel = provider?.models.find((entry) => entry.modelId === modelId);
  const versions = prompt.versions.map((item) => ({
    value: String(item.version),
    label: intl.formatMessage({ id: "settings.prompts.version" }, { version: item.version }),
  }));

  return (
    <>
      <DialogBody className="px-4 py-4 sm:px-6">
        <form
          id={formId}
          className="min-w-0 space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!provider || !selectedModel || !name.trim() || pending) return;
            if (
              await mutate({
                kind: "savePlan",
                id: plan?.id,
                project,
                promptId: prompt.id,
                title: name,
                selection: { providerId: provider.providerId, modelId: selectedModel.modelId },
                version: version ? Number(version) : null,
                makeDefault: plan?.isDefault ?? false,
              })
            )
              close();
          }}
        >
          <label className="grid gap-1.5 text-ui-sm font-medium">
            {t("planName")}
            <Input
              maxLength={160}
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <PromptSelect
              label={t("providerConnection")}
              value={providerId}
              disabled={pending}
              onChange={(value) => {
                setProviderId(value);
                setModelId("");
              }}
              options={[
                { value: "", label: t("chooseProvider"), disabled: true },
                ...(providerId && !provider
                  ? [
                      {
                        value: providerId,
                        label: `${providerId} · ${t("unavailable")}`,
                        disabled: true,
                      },
                    ]
                  : []),
                ...providers.map((entry) => ({
                  value: entry.providerId,
                  label: providerLabel(entry),
                })),
              ]}
            />
            <PromptSelect
              label={t("model")}
              value={modelId}
              disabled={pending || !provider}
              onChange={setModelId}
              options={[
                { value: "", label: t("chooseModel"), disabled: true },
                ...(modelId && !selectedModel
                  ? [{ value: modelId, label: `${modelId} · ${t("unavailable")}`, disabled: true }]
                  : []),
                ...(provider?.models.map((entry) => ({
                  value: entry.modelId,
                  label: entry.modelId,
                })) ?? []),
              ]}
            />
          </div>
          <PromptSelect
            label={t("bindingVersion")}
            value={version}
            onChange={setVersion}
            options={[{ value: "", label: t("latest") }, ...versions]}
          />
        </form>
      </DialogBody>
      <DialogFooter className={promptFooterClass}>
        {plan && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="me-auto text-destructive"
            disabled={pending}
            onClick={async () => {
              if (await mutate({ kind: "deletePlan", id: plan.id })) close();
            }}
          >
            {t("removePlan")}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          form={formId}
          type="submit"
          size="sm"
          disabled={!selectedModel || pending || !name.trim()}
        >
          {t("saveBinding")}
        </Button>
      </DialogFooter>
    </>
  );
}

export function PromptModelBindings({
  prompt,
  project,
  plans,
  modelService,
  mutate,
  pending,
}: MutationProps & {
  prompt: PromptEntry;
  project: string;
  plans: PromptPlan[];
  modelService?: IModelSelectionService;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [editing, setEditing] = useState<string | null>();
  const read = useModelSelectionServiceView(modelService, Boolean(project)).state;
  const view = read.status === "ready" ? read.view : undefined;
  const projectPlans = plans.filter((plan) => plan.project === project);
  const selected = projectPlans.find((plan) => plan.id === editing);
  if (editing === null || selected) {
    return (
      <PlanEditor
        key={selected?.id ?? "new"}
        plan={selected}
        prompt={prompt}
        project={project}
        view={view}
        mutate={mutate}
        pending={pending}
        close={() => setEditing(undefined)}
      />
    );
  }

  return (
    <>
      <DialogBody className="space-y-3 px-4 py-4 sm:px-6">
        <p className="text-ui-sm text-foreground-subtle">
          {t(project ? "bindingsHint" : "appearanceInProject")}
        </p>
        {projectPlans.length > 0 && (
          <ul className="divide-y divide-border rounded-xl border border-card-border bg-card">
            {projectPlans.map((plan) => {
              const provider = view?.providers.find(
                (entry) => entry.providerId === plan.selection.providerId,
              );
              return (
                <li key={plan.id}>
                  <Button
                    variant="ghost"
                    className="h-auto min-h-10 w-full justify-between px-3 py-2 text-start"
                    onClick={() => setEditing(plan.id)}
                  >
                    <span className="min-w-0">
                      <span className="block truncate">{plan.title}</span>
                      <span className="block truncate text-ui-sm font-normal text-foreground-subtle">
                        {provider ? providerLabel(provider) : plan.selection.providerId}
                        {" / "}
                        {plan.selection.modelId}
                        {" · "}
                        {plan.version === null
                          ? t("latest")
                          : intl.formatMessage(
                              { id: "settings.prompts.version" },
                              { version: plan.version },
                            )}
                      </span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-foreground-subtle" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        {!project && plans.length > 0 && (
          <ul className="space-y-1 text-ui-sm text-foreground-subtle">
            {plans.map((plan) => (
              <li key={plan.id} className="wrap-anywhere">
                {plan.title} · {plan.project}
              </li>
            ))}
          </ul>
        )}
      </DialogBody>
      {project && (
        <DialogFooter className={promptFooterClass}>
          <Button size="sm" disabled={pending} onClick={() => setEditing(null)}>
            <Plus aria-hidden className="size-4" />
            {t("addPlan")}
          </Button>
        </DialogFooter>
      )}
    </>
  );
}
