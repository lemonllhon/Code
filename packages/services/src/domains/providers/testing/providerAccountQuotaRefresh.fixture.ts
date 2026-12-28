import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AuthDriver, AuthWireProtocol } from "@lcode/provider-node";
import { ProviderAccounts } from "#src/domains/providers/model-provider/providerAccounts.js";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 真正的 Host 账号/票据/流生命周期；只有厂商 IO 是合成 driver。 */
export async function quotaRoutingFixture(
  t: TestContext,
  protocol: AuthWireProtocol = "anthropic-messages",
  count = 1,
  channelId = "commandcode-plan",
  models: string | readonly [string, ...string[]] = "model",
  routingPortability: "portable" | "unknown" = "portable",
) {
  const modelIds = typeof models === "string" ? [models] : models;
  let time = Date.parse("2026-10-22T04:00:00Z");
  t.mock.method(Date, "now", () => time);
  const directory = await mkdtemp(join(tmpdir(), "oauth-quota-refresh-"));
  const saved = new Map<string, string>();
  const posts: { id?: string; access?: unknown }[] = [];
  const tickets = new Map<string, { baseURL: string; apiKey: string }>();
  const bodies = new Map<string, string>();
  let quotaReads = 0;
  let beforeRouting: (() => void | Promise<void>) | undefined;
  // 显式使用全局 Response 类型，避免隔离检出生成声明时泄漏依赖目录的绝对类型路径。
  let modelResponse: () => Response = () => new Response("fixture");
  let readQuota: NonNullable<AuthDriver["quota"]> = async () => ({
    windows: [{ id: "short", name: "5 hours", used: 20 }],
  });
  const service = new ProviderAccounts({
    lockPath: join(directory, "accounts"),
    channels: [{ id: channelId, name: "Fixture provider" }],
    readRouting: async () => {
      await beforeRouting?.();
      return { version: 1, strategy: "reliable-first" };
    },
    credentials: {
      load: async (key) => saved.get(key) ?? null,
      save: async (key, value) => {
        saved.set(key, value);
      },
      delete: async (key) => {
        saved.delete(key);
      },
    },
    factory: async () => ({
      routingSingleAttempt: true,
      methods: async () => [{ id: "login", label: "Fixture", type: "oauth" }],
      authorize: async () => ({
        method: "code",
        complete: async (code) => ({ type: "oauth", access: "fixture-only", accountId: code }),
      }),
      models: async () =>
        modelIds.map((id) => ({
          id,
          name: "Fixture",
          baseURL: "https://fixture.invalid/v1",
          protocol,
          routingPortability,
        })),
      quota: async (context) => {
        quotaReads++;
        return readQuota(context);
      },
      fetch: async (_request, context) => {
        posts.push({ id: context.connectionId, access: (await context.read())?.access });
        return modelResponse();
      },
    }),
  });
  t.after(async () => {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const attempt = await service.startAuthorization({
      channelId,
      methodId: "login",
    });
    const completed = await service.completeAuthorization(attempt.attemptId, String(i));
    ids.push(completed.connectionId!);
  }
  const suffix =
    protocol === "anthropic-messages"
      ? "/messages"
      : protocol === "openai-responses"
        ? "/responses"
        : "/chat/completions";
  async function sendForModel(
    modelId: string,
    attemptId: string,
    signal?: AbortSignal,
    turnId = attemptId,
    payload: unknown = { model: modelId, messages: [] },
  ) {
    const auth = await service.resolveRequestAuth(channelId, modelId, protocol, "session", {
      capability: "single-attempt-routing-v1",
      workspaceKey: "fixture-workspace",
      sessionId: "session",
      turnId,
      attemptId,
    });
    tickets.set(attemptId, auth);
    const response = await fetch(auth.baseURL + suffix, {
      method: "POST",
      headers: { authorization: `Bearer ${auth.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
    bodies.set(attemptId, await response.text());
    return response;
  }
  return {
    service,
    ids,
    posts,
    tickets,
    bodies,
    send: sendForModel.bind(null, modelIds[0]!),
    sendForModel,
    suffix,
    get quotaReads() {
      return quotaReads;
    },
    advance: (ms: number) => {
      time += ms;
    },
    setQuota: (next: typeof readQuota) => {
      readQuota = next;
    },
    setResponse: (next: typeof modelResponse) => {
      modelResponse = next;
    },
    setBeforeRouting: (next: typeof beforeRouting) => {
      beforeRouting = next;
    },
  };
}
