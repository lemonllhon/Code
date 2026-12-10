import { useId, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { IModelSelectionService, ModelSelectionView } from "@lcode/services";
import type { PromptEntry, PromptLibraryChange, PromptPlan } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { DialogBody, DialogFooter } from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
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

export interface PromptBindingProject {
  value: string;
  label: string;
  path: string;
}

type PlanGroup = [PromptPlan, ...PromptPlan[]];

function groupPlans(plans: PromptPlan[]): PlanGroup[] {
  const byConfiguration = new Map<string, PlanGroup[]>();
  for (const plan of plans) {
    const { providerId, modelId } = plan.selection;
    const key = JSON.stringify([plan.title, providerId, modelId, plan.version]);
    const groups = byConfiguration.get(key) ?? [];
    const group = groups.find((items) => items.every((item) => item.project !== plan.project));
    if (group) group.push(plan);
    else groups.push([plan]);
    byConfiguration.set(key, groups);
  }
  return [...byConfiguration.values()].flat();
}

function PlanEditor({
  plans,
  prompt,
  projects,
  view,
  mutate,
  pending,
  close,
}: MutationProps & {
  plans: PromptPlan[];
  prompt: PromptEntry;
  projects: PromptBindingProject[];
  view?: ModelSelectionView;
  close(): void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const formId = useId();
  const plan = plans[0];
  const [selectedProjects, setSelectedProjects] = useState(() => {
    if (plans.length) return plans.map((entry) => entry.project);
    const originalProject = projects.find(({ value }) => value === prompt.project);
    return originalProject ? [originalProject.value] : [];
  });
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
  const projectOptions = [
    ...projects,
    ...plans
      .filter((entry) => !projects.some(({ value }) => value === entry.project))
      .map((entry) => ({
        value: entry.project,
        label: entry.project,
        path: t("unavailable"),
      })),
  ];
  const canSave = Boolean(selectedModel && selectedProjects.length && name.trim() && !pending);

  async function save(projectKeys: string[]) {
    const config = projectKeys.length
      ? {
          title: name,
          selection: { providerId, modelId },
          version: version ? Number(version) : null,
        }
      : plan;
    if (pending || !config) return;
    if (
      await mutate({
        kind: "savePlanProjects",
        expectedPlans: plans,
        projects: projectKeys,
        promptId: prompt.id,
        title: config.title,
        selection: config.selection,
        version: config.version,
      })
    )
      close();
  }

  return (
    <>
      <DialogBody className="px-4 py-4 sm:px-6">
        <form
          id={formId}
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) void save(selectedProjects);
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
          <fieldset disabled={pending} className="min-w-0">
            <legend className="mb-1.5 text-ui-sm font-medium">{t("scope")}</legend>
            <div className="max-h-44 divide-y divide-border overflow-y-auto rounded-xl border border-card-border">
              {projectOptions.map(({ value, label, path }) => (
                <label
                  key={value}
                  className="flex min-h-9 cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-hover"
                >
                  <Checkbox
                    aria-label={label}
                    checked={selectedProjects.includes(value)}
                    onCheckedChange={(checked) =>
                      setSelectedProjects((current) =>
                        checked ? [...current, value] : current.filter((item) => item !== value),
                      )
                    }
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-ui-sm" title={label}>
                      {label}
                    </span>
                    {path && (
                      <span
                        className="block truncate text-ui-xs text-foreground-subtle"
                        title={path}
                      >
                        {path}
                      </span>
                    )}
                  </span>
                </label>
              ))}
              {projectOptions.length === 0 && (
                <p className="px-3 py-2 text-ui-sm text-foreground-subtle">{t("noProjects")}</p>
              )}
            </div>
          </fieldset>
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
            onClick={() => void save([])}
          >
            {t("removePlan")}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button form={formId} type="submit" size="sm" disabled={!canSave}>
          {t("saveBinding")}
        </Button>
      </DialogFooter>
    </>
  );
}

export function PromptModelBindings({
  prompt,
  projects,
  plans,
  modelService,
  mutate,
  pending,
}: MutationProps & {
  prompt: PromptEntry;
  projects: PromptBindingProject[];
  plans: PromptPlan[];
  modelService?: IModelSelectionService;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [editing, setEditing] = useState<PromptPlan[]>();
  const read = useModelSelectionServiceView(
    modelService,
    projects.length > 0 || plans.length > 0,
  ).state;
  const view = read.status === "ready" ? read.view : undefined;
  if (editing) {
    return (
      <PlanEditor
        plans={editing}
        prompt={prompt}
        projects={projects}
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
          {t(projects.length || plans.length ? "bindingsHint" : "noProjects")}
        </p>
        {plans.length > 0 && (
          <ul className="divide-y divide-border rounded-xl border border-card-border bg-card">
            {groupPlans(plans).map((group) => {
              const plan = group[0];
              const provider = view?.providers.find(
                (entry) => entry.providerId === plan.selection.providerId,
              );
              const names = group
                .map(
                  ({ project }) =>
                    projects.find(({ value }) => value === project)?.label ?? project,
                )
                .join(" · ");
              return (
                <li key={plan.id}>
                  <Button
                    variant="ghost"
                    className="h-auto min-h-10 w-full justify-between px-3 py-2 text-start"
                    onClick={() => setEditing(group)}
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
                      <span
                        className="block truncate text-ui-xs font-normal text-foreground-subtle"
                        title={names}
                      >
                        {names}
                      </span>
                    </span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-foreground-subtle" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </DialogBody>
      <DialogFooter className={promptFooterClass}>
        <Button
          size="sm"
          disabled={pending || projects.length === 0}
          onClick={() => setEditing([])}
        >
          <Plus aria-hidden className="size-4" />
          {t("addPlan")}
        </Button>
      </DialogFooter>
    </>
  );
}
