import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import type { ModelSelection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useSavedWorkflowProjectTargets } from "@/features/settings/automations/saved-workflows/useSavedWorkflowProjectTargets.js";
import {
  useSavedWorkflowStore,
  selectSavedWorkflowState,
} from "@/features/settings/automations/store/savedWorkflowStore.js";
import { Tier } from "@/features/settings/model-plans/PlanControls.js";
import { type ComposerOrchestration, useDispatchLabels } from "./useComposerOrchestration.js";
import { workflowTemplates as builtins } from "./dispatchMentions.js";

export function readArgs(text: string): Record<string, unknown> | undefined | null {
  if (!text.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return Object.fromEntries(Object.entries(parsed));
  } catch {
    return null;
  }
  return null;
}

export interface ActorDraft {
  key: string;
  name: string;
  selection?: ModelSelection;
}

interface Props {
  control: ComposerOrchestration;
  name?: string;
  setName: (value?: string) => void;
  argsText: string;
  setArgsText: (value: string) => void;
  actors: ActorDraft[];
  setActors: (value: ActorDraft[]) => void;
}

function serializeArgsObject(obj: Record<string, unknown>): string {
  const cleaned = Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined && value !== ""),
  );
  return Object.keys(cleaned).length > 0 ? JSON.stringify(cleaned, null, 2) : "";
}

export function WorkflowFields({
  control,
  name,
  setName,
  argsText,
  setArgsText,
  actors,
  setActors,
}: Props) {
  const t = useDispatchLabels();
  const { scope } = control;
  const { services, rpcReady, remoteSessionId } = useWorkspaceServicesResolution(
    scope.workspacePath,
    scope.remoteSessionId ?? null,
    scope.workspaceIdentity,
  );
  const { target } = useSavedWorkflowProjectTargets(scope, remoteSessionId);
  const state = useSavedWorkflowStore((store) => selectSavedWorkflowState(store, target));
  const load = useSavedWorkflowStore((store) => store.load);
  const refresh = useCallback(() => {
    if (rpcReady) void load(target, services.lcodeAgentService);
  }, [rpcReady, load, target, services.lcodeAgentService]);
  useEffect(refresh, [refresh]);

  const [rawJsonMode, setRawJsonMode] = useState(false);
  const names = useMemo(
    () =>
      new Set([
        ...builtins.keys(),
        ...state.entries.map((entry) => entry.name),
        ...(name ? [name] : []),
      ]),
    [name, state.entries],
  );
  const definition = state.entries.find((entry) => entry.name === name);
  const argEntries = useMemo(() => Object.entries(definition?.args ?? {}), [definition?.args]);
  const hasSchemaArgs = argEntries.length > 0;
  const parsedArgs = readArgs(argsText);
  const useFormFields = hasSchemaArgs && !rawJsonMode && parsedArgs !== null;
  const suggested = name ? builtins.get(name) : undefined;

  const updateFormField = (field: string, value: unknown) => {
    const base = parsedArgs ?? {};
    setArgsText(serializeArgsObject({ ...base, [field]: value }));
  };

  const add = (actor = "") =>
    setActors([
      ...actors,
      {
        name: actor,
        key:
          globalThis.crypto?.randomUUID?.() ??
          "actor-" + Date.now() + "-" + Math.random().toString(36).slice(2),
      },
    ]);
  const edit = (index: number, change: Partial<ActorDraft>) =>
    setActors(actors.map((actor, i) => (i === index ? { ...actor, ...change } : actor)));

  return (
    <>
      <div className="space-y-1">
        <span className="text-ui-base">{t("workflowName")}</span>
        <Select
          value={name ?? "__generate__"}
          onValueChange={(value) => {
            const next = value === "__generate__" ? undefined : value;
            if (next === name) return;
            setName(next);
            setArgsText("");
            setActors([]);
            setRawJsonMode(false);
          }}
        >
          <SelectTrigger
            aria-label={t("workflowName")}
            data-testid="orchestration-workflow-name"
            className="w-full min-w-0 rounded-lg"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="__generate__">{t("workflowAuto")}</SelectItem>
            {[...names].map((value) => (
              <SelectItem key={value} value={value}>
                {value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {state.loading ? (
          <p role="status" className="text-ui-sm text-foreground-subtle">
            {t("loading")}
          </p>
        ) : null}
        {state.error ? (
          <div className="text-ui-sm text-warning">
            {t("workflowUnavailable")}{" "}
            <Button type="button" variant="ghost" onClick={refresh}>
              {t("refresh")}
            </Button>
          </div>
        ) : null}
        {definition ? (
          <p className="text-ui-sm text-foreground-subtle">{definition.description}</p>
        ) : null}
      </div>

      {name || argsText ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-base">{t("workflowArgs")}</span>
            {hasSchemaArgs ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="orchestration-workflow-args-mode"
                disabled={rawJsonMode && parsedArgs === null}
                onClick={() => setRawJsonMode((prev) => !prev)}
                className="h-6 px-2 text-ui-xs"
              >
                {t(useFormFields ? "workflowJsonMode" : "workflowFormMode")}
              </Button>
            ) : null}
          </div>
          {suggested ? (
            <p className="text-ui-sm text-foreground-subtle">{t("workflowHintArgs")}</p>
          ) : null}
          {useFormFields ? (
            <div
              data-testid="orchestration-workflow-args-form"
              className="space-y-2 rounded-xl border border-border/80 bg-surface/50 p-2.5"
            >
              {argEntries.map(([field, spec]) => {
                const rawVal = parsedArgs?.[field];
                const isBoolean = spec.type === "boolean";
                const isNumber = spec.type === "number";
                return (
                  <label key={field} className="block space-y-1 text-ui-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-medium text-foreground">
                        {field}
                        {spec.required ? (
                          <span className="ml-1 text-warning">* {t("workflowRequired")}</span>
                        ) : null}
                      </span>
                      <span className="text-foreground-subtlest">{spec.type}</span>
                    </div>
                    {spec.description ? (
                      <span className="block text-foreground-subtle">{spec.description}</span>
                    ) : null}
                    {isBoolean ? (
                      <div className="flex items-center gap-2 pt-0.5">
                        <input
                          type="checkbox"
                          data-testid={`orchestration-workflow-arg-${field}`}
                          checked={Boolean(rawVal)}
                          onChange={(event) => updateFormField(field, event.target.checked)}
                          className="size-3.5 accent-primary"
                        />
                        <span className="text-foreground-subtle">{field}</span>
                      </div>
                    ) : (
                      <Input
                        type={isNumber ? "number" : "text"}
                        data-testid={`orchestration-workflow-arg-${field}`}
                        value={rawVal === undefined ? "" : String(rawVal)}
                        onChange={(event) => {
                          const text = event.target.value;
                          if (!text) {
                            updateFormField(field, undefined);
                            return;
                          }
                          if (isNumber) {
                            const num = Number(text);
                            updateFormField(field, Number.isNaN(num) ? text : num);
                          } else {
                            updateFormField(field, text);
                          }
                        }}
                      />
                    )}
                  </label>
                );
              })}
            </div>
          ) : (
            <>
              {argEntries.map(([field, spec]) => (
                <span key={field} className="block break-words text-ui-sm text-foreground-subtle">
                  {field}
                  {spec.required ? "*" : ""} · {spec.type} {spec.description}
                </span>
              ))}
              <Textarea
                value={argsText}
                data-testid="orchestration-workflow-args-json"
                className="max-h-40 rounded-lg font-mono"
                maxLength={64000}
                onChange={(event) => setArgsText(event.target.value)}
              />
            </>
          )}
        </div>
      ) : null}

      <div className="space-y-2">
        <span className="text-ui-base">{t("newActor")}</span>
        <p className="text-ui-sm text-foreground-subtle">{t("actorHint")}</p>
        {actors.map((actor, index) => (
          <div key={actor.key} className="space-y-1 rounded-xl bg-surface p-2">
            <div className="flex min-w-0 items-center gap-1">
              <Input
                value={actor.name}
                maxLength={256}
                placeholder={t("actor")}
                aria-label={t("actor")}
                onChange={(e) => edit(index, { name: e.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                aria-label={t("removeActor")}
                onClick={() => setActors(actors.filter((a) => a !== actor))}
              >
                <X />
              </Button>
            </div>
            <Tier
              compact
              tier="specific"
              choices={control.choices}
              value={actor.selection}
              update={(selection) => edit(index, { selection })}
              testIdPrefix={"orchestration-actor-" + index}
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-1">
          {suggested
            ?.filter((label) => !actors.some((actor) => actor.name === label))
            .map((label) => (
              <Button
                type="button"
                key={label}
                disabled={actors.length >= 24}
                variant="outline"
                onClick={() => add(label)}
              >
                <Plus />
                {label}
              </Button>
            ))}
          <Button
            type="button"
            disabled={actors.length >= 24}
            variant="outline"
            onClick={() => add()}
          >
            <Plus />
            {t("newActor")}
          </Button>
        </div>
      </div>
    </>
  );
}
