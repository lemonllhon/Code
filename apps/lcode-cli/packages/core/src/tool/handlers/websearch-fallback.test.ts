import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import type { Model, ModelStreamEvent, SessionId, TraceId } from "@lcode/contracts";
import { executeWebSearchFallback } from "./websearch-fallback.js";
import { webSearchToolEntry } from "./websearch.js";
import type { ToolExecutionContext } from "../execution-context.js";

async function startLoopbackServer(
  t: test.TestContext,
  handler: http.RequestListener,
): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return `http://127.0.0.1:${addr.port}`;
}

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function createFakeModel(supportsNativeWebSearch: boolean, onStreamText: () => void): Model {
  return {
    id: "test-model",
    provider: "test",
    properties: {
      supportsNativeWebSearch,
      supportsVision: false,
      supportsTools: true,
      supportsReasoning: false,
      supportsStreaming: true,
      contextWindow: 128_000,
    },
    optionSpecs: {
      reasoningLevel: { values: ["low"], default: "low" },
      maxOutputTokens: { min: 1, max: 4096, default: 2048 },
    },
    async *streamText(): AsyncIterable<ModelStreamEvent> {
      onStreamText();
      yield {
        type: "source",
        sourceType: "url",
        id: "src-1",
        url: "https://native.example.com/result",
        title: "Native Result",
      };
      yield { type: "text_delta", text: "Native search answer." };
      yield {
        type: "finish",
        finishReason: "stop",
        usage: { serverToolUse: { webSearchRequests: 1 } },
      };
    },
  } as unknown as Model;
}

function createToolContext(
  model: Model,
  webSearchFallback?: ToolExecutionContext["webSearchFallback"],
): ToolExecutionContext {
  return {
    toolCallId: "tc-u08-1",
    traceId: "trace-u08" as TraceId,
    sessionId: "session-u08" as SessionId,
    abortSignal: new AbortController().signal,
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    model,
    webSearchFallback,
  };
}

test("U08 executeWebSearchFallback supports Search1API, Tavily, Exa, and SearXNG with crawl summary and domain filtering", async (t) => {
  const received: Array<{ path: string; method: string; auth?: string; xKey?: string; body: string }> = [];
  const baseUrl = await startLoopbackServer(t, async (req, res) => {
    const body = await readRequestBody(req);
    received.push({
      path: req.url ?? "",
      method: req.method ?? "",
      auth: req.headers.authorization,
      xKey: typeof req.headers["x-api-key"] === "string" ? req.headers["x-api-key"] : undefined,
      body,
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.url?.startsWith("/search?format=json")) {
      res.end(
        JSON.stringify({
          results: [
            { url: "https://docs.example.org/guide", title: "SearX Guide", content: "Self-hosted snippet" },
            { url: "https://blocked.example.net/spam", title: "Blocked", content: "Ignored" },
            { url: "javascript:alert(1)", title: "Unsafe", content: "Ignored" },
          ],
        }),
      );
      return;
    }
    const parsed = JSON.parse(body || "{}") as Record<string, unknown>;
    if ("search_service" in parsed) {
      res.end(
        JSON.stringify({
          results: [
            {
              link: "https://docs.example.org/s1",
              title: "Search1API Doc",
              content: "Crawled Search1API page excerpt.",
            },
          ],
        }),
      );
      return;
    }
    if ("api_key" in parsed) {
      res.end(
        JSON.stringify({
          answer: "Tavily synthesized answer.",
          results: [
            {
              url: "https://docs.example.org/tavily",
              title: "Tavily Doc",
              raw_content: "Raw crawled text.",
            },
          ],
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        results: [
          {
            url: "https://docs.example.org/exa",
            title: "Exa Doc",
            text: "Exa crawled text.",
          },
        ],
      }),
    );
  });

  const controller = new AbortController();

  const s1 = await executeWebSearchFallback(
    { query: "lcode search1api", allowed_domains: ["example.org"] },
    { enabled: true, provider: "search1api", endpoint: baseUrl, apiKey: "s1-secret", crawlResults: 2, maxResults: 5 },
    { abortSignal: controller.signal, startedAt: Date.now(), toolCallId: "tc-1" },
  );
  assert.equal(s1.results.length, 1);
  assert.equal(s1.results[0]?.url, "https://docs.example.org/s1");
  assert.ok(s1.summary?.includes("Crawled Search1API page excerpt."));
  assert.equal(received[0]?.auth, "Bearer s1-secret");
  assert.equal(JSON.parse(received[0]!.body).crawl_results, 2);

  const tv = await executeWebSearchFallback(
    { query: "lcode tavily" },
    { enabled: true, provider: "tavily", endpoint: baseUrl, apiKey: "tv-secret", crawlResults: 1, maxResults: 5 },
    { abortSignal: controller.signal, startedAt: Date.now(), toolCallId: "tc-2" },
  );
  assert.ok(tv.summary?.includes("Tavily synthesized answer."));
  assert.equal(tv.sources[0]?.url, "https://docs.example.org/tavily");

  const exa = await executeWebSearchFallback(
    { query: "lcode exa" },
    { enabled: true, provider: "exa", endpoint: baseUrl, apiKey: "exa-secret", crawlResults: 1, maxResults: 5 },
    { abortSignal: controller.signal, startedAt: Date.now(), toolCallId: "tc-3" },
  );
  assert.equal(received[2]?.xKey, "exa-secret");
  assert.ok(exa.summary?.includes("Exa crawled text."));

  const sx = await executeWebSearchFallback(
    { query: "lcode searxng", blocked_domains: ["blocked.example.net"] },
    { enabled: true, provider: "searxng", endpoint: baseUrl, crawlResults: 0, maxResults: 5 },
    { abortSignal: controller.signal, startedAt: Date.now(), toolCallId: "tc-4" },
  );
  assert.equal(sx.results.length, 1);
  assert.equal(sx.results[0]?.url, "https://docs.example.org/guide");
});

test("U08 HTTP 402 is non-retryable without echoing secret error body, and redirects are rejected", async (t) => {
  const baseUrl = await startLoopbackServer(t, (req, res) => {
    if (req.url === "/redirect/search") {
      res.writeHead(302, { Location: "http://127.0.0.1:9/steal" });
      res.end();
      return;
    }
    res.writeHead(402, { "Content-Type": "text/plain" });
    res.end("payment required for reflected token sk-must-never-leak");
  });

  const controller = new AbortController();
  await assert.rejects(
    () =>
      executeWebSearchFallback(
        { query: "credits check" },
        { enabled: true, provider: "search1api", endpoint: baseUrl, apiKey: "sk-must-never-leak", crawlResults: 0, maxResults: 5 },
        { abortSignal: controller.signal, startedAt: Date.now(), toolCallId: "tc-402" },
      ),
    (err: unknown) => {
      const error = err as { recoverable?: boolean; message?: string; context?: Record<string, unknown> };
      assert.equal(error.recoverable, false, "HTTP 402 must not be retryable");
      assert.equal(error.context?.status, 402);
      assert.equal(error.context?.nonRetryable, true);
      assert.ok(error.message?.includes("402"));
      assert.equal(
        error.message?.includes("sk-must-never-leak"),
        false,
        "must never echo upstream non-2xx body",
      );
      return true;
    },
  );

  await assert.rejects(
    () =>
      executeWebSearchFallback(
        { query: "redirect check" },
        {
          enabled: true,
          provider: "search1api",
          endpoint: `${baseUrl}/redirect`,
          apiKey: "sk-token",
          crawlResults: 0,
          maxResults: 5,
        },
        { abortSignal: controller.signal, startedAt: Date.now(), toolCallId: "tc-302" },
      ),
    /redirected|failed/iu,
  );
});

test("U08 webSearchHandler strictly avoids dual-dispatch when supportsNativeWebSearch is true, and routes to fallback only when false", async (t) => {
  let fallbackHits = 0;
  const baseUrl = await startLoopbackServer(t, (_req, res) => {
    fallbackHits += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        results: [{ link: "https://fallback.example.org/a", title: "Fallback Result", content: "Fallback body" }],
      }),
    );
  });

  const fallbackConfig = {
    enabled: true,
    provider: "search1api" as const,
    endpoint: baseUrl,
    apiKey: "s1-test",
    crawlResults: 1,
    maxResults: 5,
  };

  let nativeHits = 0;
  const nativeModel = createFakeModel(true, () => {
    nativeHits += 1;
  });
  const nativeOutput = (await webSearchToolEntry.handler(
    { query: "native first" },
    createToolContext(nativeModel, fallbackConfig),
  )) as { sources: Array<{ url: string }> };

  assert.equal(nativeHits, 1, "native search must execute once");
  assert.equal(fallbackHits, 0, "external fallback MUST NOT be called when model has native search");
  assert.equal(nativeOutput.sources[0]?.url, "https://native.example.com/result");

  let nonNativeModelHits = 0;
  const nonNativeModel = createFakeModel(false, () => {
    nonNativeModelHits += 1;
  });
  const fallbackOutput = (await webSearchToolEntry.handler(
    { query: "fallback query" },
    createToolContext(nonNativeModel, fallbackConfig),
  )) as { sources: Array<{ url: string }> };

  assert.equal(nonNativeModelHits, 0, "native streamText must not run when model lacks native search");
  assert.equal(fallbackHits, 1, "external fallback must serve non-native model");
  assert.equal(fallbackOutput.sources[0]?.url, "https://fallback.example.org/a");
});
