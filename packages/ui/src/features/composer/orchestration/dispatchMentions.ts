import { createContext } from "react";
import type { PlanChoice } from "@/features/settings/model-plans/planModelHelpers.js";
import {
  filterMentionItemsWithOptions,
  type MentionResultGroup,
} from "../mentions/mentionSearch.js";
import type { MentionItem } from "../mentions/mentionTypes.js";
import type { TaskSeed } from "./useComposerOrchestration.js";

type DispatchGroups = (query: string) => MentionResultGroup[];
export const DispatchMentionContext = createContext<DispatchGroups | undefined>(undefined);
export const workflowTemplates = new Map([
  ["plan-implement-verify", ["planner", "worker", "final-reviewer"]],
  ["review-diff", ["reviewer", "confirmer", "review-summarizer"]],
  ["deep-investigate", ["investigator", "investigation-synthesizer"]],
]);

// 候选只触发本地编辑器；输入中的同名 @ 文本、剪贴板和旧会话都不获得派发能力。
export function makeDispatchMentions(
  t: (key: string) => string,
  open: (item: TaskSeed) => void,
  choices: PlanChoice[],
  roles: Map<string, string>,
  workflows: boolean,
): DispatchGroups {
  function option(
    id: string,
    label: string,
    description: string,
    seed: TaskSeed,
    keywords: string[] = [],
  ): MentionItem {
    return {
      id: "dispatch-" + id,
      category: "commands",
      label,
      description,
      value: label,
      markdown: "",
      keywords,
      onDispatch: () => open(seed),
    };
  }
  const models = choices.map((choice) =>
    option(
      JSON.stringify([choice.selection.providerId, choice.selection.modelId]),
      choice.displayName ?? choice.label,
      choice.providerName ?? "",
      { kind: "agent", selection: choice.selection },
      [choice.selection.providerId, choice.selection.modelId, choice.label],
    ),
  );
  const agents = Array.from(roles, ([name, label]) =>
    option("role-" + name, label, name, { kind: "agent", role: name }, [name]),
  );
  const flow = workflows
    ? [option("workflow", t("workflow"), t("byWorkflow"), { kind: "workflow" }, ["workflow"])]
    : [];
  const templates = workflows
    ? [
        ...flow,
        ...Array.from(workflowTemplates.keys(), (name) =>
          option("flow-" + name, name, t("byWorkflow"), { kind: "workflow", workflow: { name } }),
        ),
      ]
    : [];
  const group = (key: string, items: MentionItem[]): MentionResultGroup => ({
    id: "dispatch-" + key,
    title: t(key),
    items,
    emptyText: "",
    loading: false,
    errorText: null,
  });
  return (query) => {
    if (!query.trim())
      return [
        group("title", [
          option("model", t("byModel"), "@", { kind: "agent" }),
          option("role", t("byRole"), "@", { kind: "agent" }),
          ...flow,
        ]),
      ];
    return [
      group("byModel", filterMentionItemsWithOptions(models, query)),
      group("byRole", filterMentionItemsWithOptions(agents, query)),
      group("workflow", filterMentionItemsWithOptions(templates, query)),
    ];
  };
}
