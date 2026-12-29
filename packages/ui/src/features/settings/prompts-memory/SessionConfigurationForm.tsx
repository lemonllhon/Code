import { useState } from "react";
import { ShieldCheck, SlidersHorizontal } from "lucide-react";
import {
  gitCommitReviewModeSchema,
  resolveProjectExecutionPolicy,
  resolveSessionDefaults,
  resolveSessionExecutionPreference,
  sessionApprovalModeSchema,
  type AppSettings,
  type ModelSelection,
  type ProjectExecutionPreference,
} from "@lcode/shared";
import { completeNewModelSelection, resolveModelSelectionSpeed } from "@lcode/provider";
import { useServices } from "@/shared/hooks/useServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useModelSelectionServiceView } from "@/features/settings/providers/hooks/useModelSelectionView.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { thoughtLevelLabelId } from "@/features/composer/toolbar/thoughtLevelLabels.js";
import {
  displayModelSpeeds,
  MODEL_DEFAULT_SPEED,
  modelSpeedLabelId,
} from "@/features/composer/toolbar/modelSpeedOptions.js";
import { resolveDraftInitialModelSelection } from "@/features/composer/model/composerRecent.js";
import { GlobalExecutionPolicySettings } from "@/features/worktree/ExecutionPolicySettings.js";
import { ExecutionPriorityControl } from "@/features/worktree/ExecutionPriorityControl.js";
import { SettingsGroupCard, SettingsRow } from "@/features/settings/shell/SettingsPageParts.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";

const INHERIT = "__inherit__";
type DefaultPatch = Pick<
  ProjectExecutionPreference,
  | "defaultSessionModelSelection"
  | "defaultSessionApprovalMode"
  | "executionPreference"
  | "gitCommitReviewMode"
>;

function ConfigurationSelect({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
  description,
}: {
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  disabled: boolean;
  onChange: (value: string) => void;
  description?: string;
}) {
  return (
    <SettingsRow
      label={label}
      description={description}
      controlLayout="wide"
      control={
        <Select value={value} disabled={disabled} onValueChange={onChange}>
          <SelectTrigger
            size="lg"
            className="w-full"
            aria-label={label}
            data-testid={`configuration-${id}`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}

export function SessionConfigurationForm({
  project,
  section = "all",
}: {
  project?: { workspacePath: string; workspaceIdentity?: string };
  section?: "defaults" | "execution" | "all";
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.configuration.${key}` });
  const { settings, loading, update, error: readError } = useSettings();
  const { modelSelectionService } = useServices();
  const catalog = useModelSelectionServiceView(modelSelectionService);
  const view = catalog.state.status === "ready" ? catalog.state.view : null;
  const scope = project ? project.workspaceIdentity?.trim() || project.workspacePath : null;
  const preference = scope ? settings?.projectExecutionPreferences?.[scope] : settings;
  const selection = preference?.defaultSessionModelSelection;
  const effective = project
    ? resolveSessionDefaults(settings ?? {}, project)
    : { modelSelection: selection ?? undefined };
  // 自动/继承没有存储 ModelSelection；按当前 Host 目录预览，显式选档时才保存。
  const displayed =
    selection ??
    effective.modelSelection ??
    resolveDraftInitialModelSelection(view, null).selection;
  const providers = view?.providers ?? [];
  const provider = providers.find((item) => item.providerId === displayed?.providerId);
  const model = provider?.models.find((item) => item.modelId === displayed?.modelId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = pending || loading || !settings;
  const automatic = text(project ? "inherit" : "automatic");
  const automaticOption = { value: INHERIT, label: automatic };
  const save = async (patch: DefaultPatch) => {
    setPending(true);
    setError(null);
    try {
      const globalPatch: Partial<AppSettings> = {
        ...("defaultSessionModelSelection" in patch
          ? { defaultSessionModelSelection: patch.defaultSessionModelSelection }
          : {}),
        ...("defaultSessionApprovalMode" in patch
          ? { defaultSessionApprovalMode: patch.defaultSessionApprovalMode }
          : {}),
      };
      await update(scope ? { projectExecutionPreferences: { [scope]: patch } } : globalPatch);
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setPending(false);
    }
  };
  const selectModel = (providerId: string, modelId: string) => {
    if (!view) return;
    const next = completeNewModelSelection(view, { providerId, modelId }, { speed: "highest" });
    if (next) void save({ defaultSessionModelSelection: next });
  };
  const selectOption = (key: "reasoningLevel" | "speed", value: string) => {
    if (!displayed) return;
    const next: ModelSelection = { ...displayed, options: { ...displayed.options, [key]: value } };
    void save({ defaultSessionModelSelection: next });
  };
  const missing = (value: string) => ({
    value,
    label: `${value} (${text("unavailable")})`,
    disabled: true,
  });
  const providerOptions = [
    automaticOption,
    ...providers.map((item) => ({
      value: item.providerId,
      label: `${item.providerName || item.providerId} · ${item.config.access?.type === "oauth-account" ? "OAuth" : "API"}`,
      disabled: !item.models.some(
        (candidate) => candidate.config.optionSpecs.reasoningLevel.values.length > 0,
      ),
    })),
  ];
  if (selection && !providers.some((item) => item.providerId === selection.providerId))
    providerOptions.push(missing(selection.providerId));
  const modelOptions = [
    automaticOption,
    ...(provider?.models.map((item) => ({ value: item.modelId, label: item.modelId })) ?? []),
  ];
  if (selection && !model) modelOptions.push(missing(selection.modelId));
  const optionLabel = (value: string, id?: string) => {
    return { value, label: id ? intl.formatMessage({ id }) : value };
  };
  const reasoningValues = model?.config.optionSpecs.reasoningLevel.values ?? [];
  const reasoningOptions: Array<{ value: string; label: string; disabled?: boolean }> =
    reasoningValues.map((value) => optionLabel(value, thoughtLevelLabelId(value)));
  const reasoning = displayed?.options?.reasoningLevel;
  if (reasoning && !reasoningValues.includes(reasoning)) reasoningOptions.push(missing(reasoning));
  if (!reasoningOptions.length)
    reasoningOptions.push({ value: INHERIT, label: text("unsupported") });
  else if (!reasoning)
    reasoningOptions.unshift({ value: INHERIT, label: text("chooseOption"), disabled: true });
  const speedValues = model?.config.optionSpecs.speed?.values ?? [];
  const speedOptions = displayModelSpeeds(speedValues).map((value) =>
    optionLabel(value, modelSpeedLabelId(value)),
  );
  const speed =
    view && model && displayed
      ? resolveModelSelectionSpeed(view, displayed).options?.speed
      : undefined;
  const policy = project ? resolveProjectExecutionPolicy(settings ?? {}, project) : null;
  const execution = resolveSessionExecutionPreference(settings ?? {}, project);
  const loadError = readError ?? (catalog.state.status === "error" ? catalog.state.error : null);
  const showDefaults = section === "all" || section === "defaults";
  const showExecution = section === "all" || section === "execution";
  return (
    <div className="min-w-0 space-y-5" data-testid="session-configuration-form">
      <p className="text-ui-sm leading-5 text-foreground-subtle">
        {text(project ? "projectDescription" : "description")}
      </p>
      {showDefaults ? (
        <SettingsGroupCard
          icon={<SlidersHorizontal />}
          title={intl.formatMessage({ id: "settings.configuration.group.defaults" })}
        >
          <ConfigurationSelect
            id="provider"
            label={text("provider")}
            value={selection?.providerId ?? INHERIT}
            options={providerOptions}
            disabled={disabled || !view}
            onChange={(value) => {
              if (value === INHERIT) void save({ defaultSessionModelSelection: null });
              else {
                const selectedProvider = providers.find((item) => item.providerId === value);
                const first = selectedProvider?.models.find(
                  (item) => item.config.optionSpecs.reasoningLevel.values.length > 0,
                );
                if (first) selectModel(value, first.modelId);
              }
            }}
          />
          <ConfigurationSelect
            id="model"
            label={text("model")}
            value={selection?.modelId ?? INHERIT}
            options={modelOptions}
            disabled={disabled || !provider}
            onChange={(value) => {
              if (value === INHERIT) void save({ defaultSessionModelSelection: null });
              else if (provider) selectModel(provider.providerId, value);
            }}
          />
          <ConfigurationSelect
            id="reasoning"
            label={text("reasoning")}
            value={reasoning ?? INHERIT}
            options={reasoningOptions}
            disabled={disabled || !reasoningValues.length}
            onChange={(value) => selectOption("reasoningLevel", value)}
          />
          <ConfigurationSelect
            id="approval"
            label={text("approval")}
            value={preference?.defaultSessionApprovalMode ?? INHERIT}
            options={[
              automaticOption,
              ...sessionApprovalModeSchema.options.map((value) => ({
                value,
                label: intl.formatMessage({ id: `mode.label.glm.${value}` }),
              })),
            ]}
            disabled={disabled}
            onChange={(value) =>
              void save({
                defaultSessionApprovalMode:
                  value === INHERIT ? null : sessionApprovalModeSchema.parse(value),
              })
            }
          />
          <ConfigurationSelect
            id="speed"
            label={text("speed")}
            value={speed ?? MODEL_DEFAULT_SPEED}
            options={speedOptions}
            disabled={disabled || !model}
            onChange={(value) => {
              if (speedValues.includes(value)) selectOption("speed", value);
            }}
          />
        </SettingsGroupCard>
      ) : null}
      {showExecution ? (
        <SettingsGroupCard
          icon={<ShieldCheck />}
          title={intl.formatMessage({ id: "settings.configuration.group.executionAndReview" })}
        >
          {project ? (
            <>
              <SettingsRow
                label={intl.formatMessage({ id: "worktree.defaultMode" })}
                controlLayout="wide"
                control={
                  <ExecutionPriorityControl
                    globalPriority={execution.globalPriority}
                    project={execution.projectPreference}
                    disabled={disabled}
                    onProjectPreference={(executionPreference) =>
                      void save({ executionPreference })
                    }
                  />
                }
              />
              <ConfigurationSelect
                id="review"
                label={intl.formatMessage({ id: "settings.gitCommitReviewMode" })}
                description={intl.formatMessage({ id: "settings.gitCommitReviewModeDescription" })}
                value={policy?.gitCommitReviewPreference ?? "inherit"}
                options={[
                  { value: "inherit", label: text("inherit") },
                  ...gitCommitReviewModeSchema.options.map((value) => ({
                    value,
                    label: intl.formatMessage({ id: `settings.gitCommitReviewMode.${value}` }),
                  })),
                ]}
                disabled={disabled}
                onChange={(value) =>
                  void save({
                    gitCommitReviewMode: value as ProjectExecutionPreference["gitCommitReviewMode"],
                  })
                }
              />
            </>
          ) : (
            <GlobalExecutionPolicySettings />
          )}
        </SettingsGroupCard>
      ) : null}
      {error || loadError ? (
        <SettingsNotice tone="destructive" role="alert">
          {error ?? getErrorMessage(loadError)}
        </SettingsNotice>
      ) : null}
    </div>
  );
}
