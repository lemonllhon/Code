import assert from "node:assert/strict";
import {
  createModelId,
  createModelProviderId,
  SessionEventType,
  type MessagePart,
  type Model,
  type ModelStreamEvent,
  type ModelTextRequest,
  type ModelTextResult,
  type PermissionBrokerPort,
  type SessionEvent,
  type SessionStorePort,
  type TodoItem,
} from "@lcode/contracts";

export const checklistDraft = "本次请求缺少工作工具，无法继续执行。";

export function checklistStop(
  rawFinishReason: "end_turn" | "refusal" | "reasoning",
): ModelTextResult {
  const reasoningOnly = rawFinishReason === "reasoning";
  return {
    text: reasoningOnly ? "" : rawFinishReason === "refusal" ? "Declined." : checklistDraft,
    usage: {},
    finishReason: "stop",
    reasoning: [{ type: "reasoning", text: "Review" }],
    ...(reasoningOnly ? { reasoningOnlyStop: true } : {}),
    providerMetadata: { rawFinishReason: reasoningOnly ? "end_turn" : rawFinishReason },
  };
}

export function checklistStore(
  writes: TodoItem[][],
  parts: MessagePart[],
  persisted: unknown[],
): SessionStorePort {
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected operation in checklist store");
  };
  return {
    createSession: async (input) => ({
      ...input,
      taskType: input.taskType ?? "interactive",
      time: { created: 1, updated: 1 },
    }),
    updateSession: unexpected,
    listSessions: async () => [],
    removeMessage: unexpected,
    removePart: unexpected,
    messageWithParts: unexpected,
    setTarget: unexpected,
    createTarget: unexpected,
    updateTargetStatus: unexpected,
    accountTargetUsage: unexpected,
    updateTargetSummaryTitle: unexpected,
    clearTarget: unexpected,
    getProjectPermission: async () => null,
    saveProjectPermission: unexpected,
    setRevert: unexpected,
    clearRevert: unexpected,
    getSession: async () => null,
    readTarget: async () => null,
    messages: async () => [],
    saveMessage: async (message) => {
      persisted.push(message);
    },
    savePart: async (part) => {
      parts.push(part);
      persisted.push(part);
    },
    saveParts: async (batch) => {
      parts.push(...batch.parts);
      persisted.push(batch);
    },
    readTodos: async () => writes.at(-1) ?? [],
    updateTodos: async ({ todos }) => {
      writes.push(structuredClone(todos));
    },
  };
}

export function checklistModel(
  next: (request: ModelTextRequest) => ModelTextResult,
  supportsMidConversationSystem: boolean,
  cancel?: AbortController,
): Model {
  return {
    providerId: createModelProviderId("fixture"),
    modelId: createModelId("fixture"),
    options: {},
    optionSpecs: {
      maxOutputTokens: { max: 4096, map: "maxOutputTokens" },
      reasoningLevel: { values: ["medium"], map: "reasoningLevel" },
    },
    bind() {
      return this;
    },
    properties: {
      contextWindow: 128000,
      requiresMfjsToolSchema: false,
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: false,
      inputFormat: {
        supportsText: true,
        supportsAudio: false,
        supportsPdf: false,
        supportsImage: false,
        supportsVideo: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem,
    },
    generateText: async (request: ModelTextRequest) => next(request),
    streamText: async function* (request: ModelTextRequest): AsyncGenerator<ModelStreamEvent> {
      const result = next(request);
      for (const block of result.reasoning ?? []) {
        yield { type: "reasoning_delta", id: "review", text: block.text };
      }
      if (result.text) {
        yield { type: "text_start", id: "reply" };
        yield { type: "text_delta", id: "reply", text: result.text };
        if (cancel && result.text === checklistDraft) {
          cancel.abort(new Error("cancel checklist"));
          throw cancel.signal.reason;
        }
        yield { type: "text_end", id: "reply" };
      }
      for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
      yield {
        type: "finish",
        finishReason: result.finishReason,
        usage: result.usage,
        providerMetadata: result.providerMetadata,
        reasoningOnlyStop: result.reasoningOnlyStop,
        blankStop: result.blankStop,
      };
    },
  };
}

const question = "Which checks should run?";
export const checkSelection = {
  questions: [
    {
      question,
      header: "Checks",
      multiSelect: false,
      options: [
        { label: "Quick", description: "Only changed files" },
        { label: "All", description: "Full suite" },
      ],
    },
  ],
};

// 由真实的交互端口释放等待。模型不能在答案到达前收到下一请求，也不能提前报告完成。
export function createChecklistQuestion() {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  let count = 0;
  const permissionBroker: PermissionBrokerPort = {
    async requestPermission(request) {
      assert.equal(request.toolName, "AskUserQuestion");
      count++;
      asked.resolve();
      await answer.promise;
      return {
        decision: "modify",
        modifiedInput: { ...checkSelection, answers: { [question]: "fixture-only" } },
      };
    },
  };
  return {
    permissionBroker,
    async waitForAnswer(turn: Promise<unknown>, requests: string[], events: SessionEvent[]) {
      try {
        await Promise.race([asked.promise, turn]);
        assert.equal(count, 1);
        assert.equal(requests.length, 8);
        assert.ok(!events.some((e) => e.type === SessionEventType.TurnComplete));
      } finally {
        answer.resolve();
      }
      await turn;
      assert.equal(count, 1);
      assert.ok(requests[8]?.includes("fixture-only"));
    },
  };
}
