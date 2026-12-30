import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CREATE_WORKFLOW_SOURCE_ERROR,
  CreateWorkflowInputSchema,
  SAVED_WORKFLOW_FILE_EXTENSION,
  type CreateWorkflowInput,
  type ModelCatalogPort,
} from "@lcode/contracts";
import type { OrchestrationTask } from "@lcode/shared/lcode-protocol-v4";
import { formatModelPickerValue } from "@lcode/shared/model-selection";
import type {
  ToolHandlerFailure,
  ToolInputResolutionContext,
  ToolInputResolutionResult,
} from "../types.js";
import { resolveCreateWorkflowInput } from "./create-workflow-source.js";
import { boundGraphOfAnalysis } from "./workflow-analysis-display.js";
import { analyzeScript } from "./workflow-script-analysis.js";
import { isAvailableWorkflowSelection } from "./workflow-selection.js";

const builtinArguments = new Map([
  ["plan-implement-verify", "goal"],
  ["deep-investigate", "question"],
  ["review-diff", "focus"],
  ["arena", "goal"],
]);

function failure(message: string): ToolHandlerFailure {
  return { result: false, errorCode: 400, message };
}

function bindSource(
  input: CreateWorkflowInput,
  task: OrchestrationTask,
  context: ToolInputResolutionContext,
): { result: true; input: CreateWorkflowInput } | ToolHandlerFailure {
  const { name, args } = task.workflow ?? {};
  if (name !== undefined) {
    // 只允许已启用官方插件提供内置模板，禁止同名用户文件冒充内置模板。
    const argument = builtinArguments.get(name);
    if (argument === undefined) return { result: true, input: { saved: { name, args } } };
    const plugin = context.workflowTemplateDirs?.find(
      (entry) => entry.pluginName === "lemon-workflow",
    );
    if (!plugin) return failure("Enable the lemon-workflow plugin to use template " + name);
    return {
      result: true,
      input: {
        name,
        path: join(plugin.dir, name + SAVED_WORKFLOW_FILE_EXTENSION),
        args: { [argument]: task.task, ...args },
      },
    };
  }
  if (input.saved) {
    return {
      result: true,
      input: { ...input, saved: { ...input.saved, args: { ...input.saved.args, ...args } } },
    };
  }
  if (input.path && args)
    return { result: true, input: { ...input, args: { ...input.args, ...args } } };
  if (input.script === undefined && input.path === undefined)
    return failure(CREATE_WORKFLOW_SOURCE_ERROR);
  if (args && Object.keys(args).length > 0)
    return failure("Workflow arguments require a saved workflow or template file.");
  return { result: true, input };
}

/** 使用审批图中实际会发出 ask 的站点，循环执行者绑定站点而非某次迭代的临时名字。 */
function actorSites(script: string) {
  const graph = boundGraphOfAnalysis(analyzeScript(script));
  if (!graph) return [];
  const active = new Set(
    graph.steps.flatMap((step) => (step.kind === "ask" ? (step.lanes ?? [step.lane]) : [])),
  );
  return graph.lanes
    .filter((lane) => active.has(lane.id))
    .map((lane) => {
      const pattern = lane.namePattern;
      const name =
        lane.name ?? (pattern ? (pattern.head ?? "") + "…" + (pattern.tail ?? "") : lane.id);
      return { siteId: lane.id, name };
    });
}

function workflowSelectionError(
  input: CreateWorkflowInput,
  catalog: ModelCatalogPort | undefined,
): string | undefined {
  const selection = input.subagent_selection;
  if (selection && !isAvailableWorkflowSelection(selection, catalog)) {
    return "Unavailable workflow model or options: " + formatModelPickerValue(selection);
  }
  if (!input.actor_model_overrides?.length) return undefined;
  const sites = actorSites(input.script ?? "");
  const seen = new Set<string>();
  for (const actor of input.actor_model_overrides) {
    const site = sites.find((candidate) => candidate.siteId === actor.siteId);
    if (!site || seen.has(site.siteId) || actor.name !== undefined || actor.ordinal !== undefined) {
      return "Invalid or duplicate workflow actor site: " + (actor.siteId ?? actor.name);
    }
    seen.add(site.siteId);
    if (!isAvailableWorkflowSelection(actor.selection, catalog)) {
      return (
        "Unavailable model or options for workflow actor " +
        site.name +
        ": " +
        formatModelPickerValue(actor.selection)
      );
    }
  }
  return undefined;
}

/** 审批可以调整或清除单个执行者覆盖，但不能把本轮工作流转给别的任务或替换默认模型。 */
export function validateOrchestratedWorkflowExecution(
  input: CreateWorkflowInput,
  context: ToolInputResolutionContext,
): void {
  const id = input.orchestrationTaskId;
  if (!context.orchestration && !id && !input.subagent_selection) return;
  const task = context.orchestration?.claim("workflow", id, String(context.toolCallId));
  if (!task || task.id !== id) throw new Error("Workflow orchestration task is no longer active.");
  const selection = task.workflow?.selection;
  const expectedModel = selection === undefined ? undefined : formatModelPickerValue(selection);
  if (
    !isDeepStrictEqual(selection, input.subagent_selection) ||
    expectedModel !== input.subagent_model
  ) {
    throw new Error("The approved workflow selection must match the assigned model and options.");
  }
  const error = workflowSelectionError(input, context.modelCatalogPort);
  if (error) throw new Error(error);
}

export async function resolveOrchestratedWorkflowInput(
  raw: unknown,
  context: ToolInputResolutionContext,
): Promise<ToolInputResolutionResult> {
  const resolve = (input: unknown) =>
    resolveCreateWorkflowInput(
      input,
      context.workingDirectory ?? ".",
      context.dynamicWorkflowRunPort?.concurrencyCeiling?.(),
      context.modelCatalogPort,
    );
  // runtimeInputSchema 也负责 hook 二次校验；模型原始请求中同名字段一律不能作为审批事实。
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return resolve(raw);
  const input = { ...raw } as CreateWorkflowInput;
  delete input.actor_model_overrides;
  delete input.subagent_selection;
  const id = input.orchestrationTaskId;
  if (!context.orchestration && id === undefined) return resolve(input);
  const task = context.orchestration?.claim("workflow", id, String(context.toolCallId));
  if (!task)
    return id === undefined
      ? resolve(input)
      : failure("Unknown workflow orchestration task: " + id);

  const source = bindSource(input, task, context);
  if (!source.result) return source;
  delete source.input.subagent_model;
  const parsed = CreateWorkflowInputSchema.safeParse(source.input);
  if (!parsed.success) return failure(parsed.error.message);
  const resolved = await resolve(parsed.data);
  if (!resolved.result) return resolved;
  const bound = CreateWorkflowInputSchema.parse(resolved.input);
  bound.orchestrationTaskId = task.id;
  const { selection, actors } = task.workflow ?? {};
  if (selection) {
    bound.subagent_model = formatModelPickerValue(selection);
    bound.subagent_selection = selection;
  }
  if (actors?.length) {
    const sites = actorSites(bound.script ?? "");
    bound.actor_model_overrides = [];
    for (const actor of actors) {
      const matches = sites.filter((site) => site.name === actor.name);
      if (matches.length !== 1) {
        return failure(
          "Unknown or ambiguous workflow actor " +
            actor.name +
            ". Available actors: " +
            sites.map((site) => site.name).join(", "),
        );
      }
      bound.actor_model_overrides.push({ siteId: matches[0]!.siteId, selection: actor.selection });
    }
  }
  const error = workflowSelectionError(bound, context.modelCatalogPort);
  return error ? failure(error) : { result: true, input: bound };
}
