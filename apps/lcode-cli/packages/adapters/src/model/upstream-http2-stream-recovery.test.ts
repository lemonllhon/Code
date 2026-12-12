import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  createTraceId,
  type Logger,
  type LogContext,
  type ModelNetworkStatusEvent,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { AiSdkModelAdapterError } from "./errors.js";
import { classifyModelFailure, findProviderBusinessError } from "./failure-classifier.js";
import { createProviderBusinessErrorFetch, ProviderBusinessError } from "./model-execution.js";
import {
  defaultRuntime,
  type AiSdkModelRuntime,
  type ResolvedAiSdkModel,
} from "./runner-runtime.js";
import { runStreamText } from "./runner-stream.js";

const code = "upstream_http2_stream_error";
const message = "Upstream HTTP/2 stream failed";

for (const [status, reason, retryable] of [
  [undefined, "network_error", true],
  [200, "network_error", true],
  [401, "auth_failed", false],
  [403, "auth_failed", false],
  [400, "invalid_request", false],
  [429, "rate_limited", true],
  [503, "server_error", true],
  [409, "unknown", false],
] as const) {
  test(`structured upstream HTTP/2 error preserves HTTP classification (${status})`, () => {
    const error = new ProviderBusinessError({
      providerId: "fixture",
      providerKind: "openai-compatible",
      providerCode: code,
      providerMessage: message,
      responseStatus: status,
    });
    const failure = classifyModelFailure(error);
    assert.equal(failure.reason, reason);
    assert.equal(failure.retryable, retryable);
    assert.equal(classifyModelFailure(error, AbortSignal.abort()).reason, "cancelled");
  });
}

const delta = (value: unknown, finish: string | null = null) => ({
  choices: [{ index: 0, delta: value, finish_reason: finish }],
});
const toolDelta = (index: number, args: string) =>
  delta({
    tool_calls: [
      { index, id: `call-${index}`, type: "function", function: { name: "Read", arguments: args } },
    ],
  });
const boundaryFrames = {
  text: [delta({ content: "partial" })],
  reasoning: [delta({ reasoning_content: "partial" })],
  // 后续不同 index 的输入使已完整的第一条声明在 SSE 结束前发布。
  tool: [toolDelta(0, "{}"), toolDelta(1, "{")],
};
for (const scenario of [
  "recover",
  "exhaust",
  "cancel",
  "no-code",
  "near-code",
  "text",
  "reasoning",
  "tool",
] as const) {
  test(`HTTP SSE upstream HTTP/2 failure: ${scenario}`, { timeout: 10_000 }, async (t) => {
    const controller = new AbortController();
    const statuses: ModelNetworkStatusEvent[] = [];
    const events: ModelStreamEvent[] = [];
    const logs: LogContext[] = [];
    const logger: Logger = {
      child: () => logger,
      debug() {},
      info() {},
      error() {},
      warn(_message, context) {
        if (context) logs.push(context);
      },
    };
    let posts = 0;
    const boundary =
      scenario === "text" || scenario === "tool" || scenario === "reasoning" ? scenario : undefined;
    const providerCode =
      scenario === "no-code" ? undefined : scenario === "near-code" ? `${code}_more` : code;
    let sendErrorAfterBoundary: (() => void) | undefined;
    const server = createServer((req, res) => {
      req.resume();
      assert.equal(req.method, "POST");
      posts++;
      const frames =
        scenario === "recover" && posts === 2
          ? [delta({ content: "ok" }), delta({}, "stop")]
          : [{ error: { code: providerCode, message, type: "api_error" } }];
      res.writeHead(200, { "content-type": "text/event-stream" });
      const sendFrames = (items: unknown[]) =>
        items.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
      const end = () => res.end(sendFrames(frames) + "data: [DONE]\n\n");
      if (boundary) {
        // 写入套接字不等于 Runner 已交付。由消费端收到非空内容或完整工具声明后释放错误帧。
        sendErrorAfterBoundary = end;
        res.write(sendFrames(boundaryFrames[boundary]));
      } else end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const provider = createOpenAICompatible({
      name: "fixture",
      baseURL: `http://127.0.0.1:${address.port}/v1`,
      fetch: createProviderBusinessErrorFetch({
        providerId: "fixture",
        providerKind: "openai-compatible",
        fetch,
      }),
    });
    const resolved = {
      model: provider.chatModel("fixture"),
      modelId: "fixture",
      providerId: "fixture",
      providerKind: "openai-compatible",
      properties: {
        contextWindow: 1024,
        inputFormat: { text: true },
        outputFormat: { text: true },
      },
    } as unknown as ResolvedAiSdkModel;
    const traceId = createTraceId();
    const boundaryEvent =
      boundary === "tool" ? "tool_call" : boundary === "text" ? "text_delta" : "reasoning_delta";
    const runtime: AiSdkModelRuntime =
      scenario === "exhaust"
        ? {
            ...defaultRuntime,
            streamText(options) {
              const result = defaultRuntime.streamText(options);
              const consume = result.consumeStream.bind(result);
              result.consumeStream = async () => {
                await consume();
                if (posts === 2) throw new Error("fixture secondary cleanup failure");
              };
              return result;
            },
          }
        : defaultRuntime;
    const run = async () => {
      for await (const event of runStreamText({
        env: { LCODE_RUNTIME_ENV: "test" },
        logger,
        modelIoFullRetentionEnabled: false,
        request: {
          messages: [{ role: "user", content: "fixture" }],
          abortSignal: controller.signal,
          metadata: { traceId, toolCallId: "fixture-parent-call" },
          tools: [
            {
              name: "Read",
              description: "fixture",
              inputSchema: { type: "object", properties: {} },
            },
          ],
        },
        resolveModel: () => resolved,
        resolved,
        runtime,
        streamIdleTimeoutMs: 2000,
        retry: {
          maxAttempts: 2,
          baseDelayMs: scenario === "cancel" ? 500 : 0,
          maxDelayMs: 500,
          backoffFactor: 1,
          jitter: false,
        },
        statusSink: {
          publish(event) {
            statuses.push(event);
            if (scenario === "cancel" && event.type === "model_retry_scheduled")
              setImmediate(() => controller.abort());
          },
        },
      })) {
        events.push(event);
        if (boundary && event.type === boundaryEvent) sendErrorAfterBoundary?.();
      }
    };
    const unknown = scenario === "no-code" || scenario === "near-code";
    if (scenario === "recover") {
      await run();
      assert.deepEqual(
        events.filter((e) => e.type === "text_delta").map((e) => e.text),
        ["ok"],
      );
    } else {
      await assert.rejects(run, (error: unknown) => {
        assert.ok(error instanceof AiSdkModelAdapterError);
        assert.equal(
          error.context?.reason,
          scenario === "cancel" ? "cancelled" : unknown ? "unknown" : "network_error",
        );
        if (!unknown && scenario !== "cancel") {
          assert.equal(findProviderBusinessError(error.cause)?.providerCode, code);
          assert.equal(error.context?.providerCode, code);
          assert.equal(
            error.context?.retryDisposition,
            scenario === "exhaust" ? "exhausted" : "retryable",
          );
        }
        return true;
      });
    }
    assert.equal(posts, scenario === "exhaust" || scenario === "recover" ? 2 : 1);
    if (boundary) {
      assert.equal(events.filter((e) => e.type === boundaryEvent).length, 1);
    }
    const retryFirst = scenario === "exhaust" || scenario === "recover" || scenario === "cancel";
    assert.equal(
      statuses.filter((e) => e.type === "model_retry_scheduled").length,
      retryFirst ? 1 : 0,
    );
    const failures = logs.filter((log) => log.event === "model.request.failed");
    assert.deepEqual(
      failures.map((f) => f.retryable),
      scenario === "exhaust" ? [true, false] : [retryFirst],
    );
    if (scenario === "exhaust") {
      const cleanup = logs.filter(
        (log) =>
          log.event === "model.stream_attempt_cleanup.failed" &&
          Array.isArray(log.failures) &&
          log.failures.some(
            (failure) => failure.errorMessage === "fixture secondary cleanup failure",
          ),
      );
      assert.deepEqual(
        cleanup.map((log) => [log.attempt, log.requestId, log.traceId]),
        [[2, failures.at(-1)?.requestId, traceId]],
      );
    }
    if (!unknown)
      for (const failure of failures) {
        assert.equal(failure.providerErrorCode, code);
        assert.equal(failure.streamOutputCommitted, Boolean(boundary));
        assert.equal(failure.reason, "network_error");
        assert.equal(failure.traceId, traceId);
        assert.equal(failure.toolCallId, "fixture-parent-call");
        assert.ok(failure.requestId);
      }
  });
}
