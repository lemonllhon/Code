import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { TestContext } from "node:test";
import {
  createModelId,
  createModelProviderId,
  type ModelRequest,
  type ModelResult,
  type ModelEvent,
} from "@lcode/contracts";
import {
  resolveProviderExecutionPolicy,
  type EffectiveProviderExecutionPolicy,
} from "@lcode/shared";
import { prepareLCodeCredentialStore } from "@lcode/shared/node";
import { createSqliteSessionStore } from "../storage/session-store.js";
import { createModel } from "./model.js";
import { ModelPrivacyOwner } from "./privacy-owner.js";
import { withModelPrivacy } from "./privacy-model.js";

export const secret = "sk-fixture-0123456789abcdefghijklmnop";
export const tokenPattern = /\{\{LCODE_[A-Z]+_[a-f0-9]{32}\}\}/u;
export const unknownToken = "{{LCODE_KEY_" + "a".repeat(32) + "}}";
export const request: ModelRequest = {
  messages: [{ role: "user", content: `api_key=${secret}` }],
  options: { maxOutputTokens: 64, reasoningLevel: "low" },
};

export async function replayFixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "privacy-replay-"));
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  const scope = { sessionId: "privacy-replay-fixture", workspaceIdentity: "fixture:workspace" };
  await store.createSession({
    id: scope.sessionId as never,
    projectID: "fixture" as never,
    directory: "fixture",
    title: "fixture",
    slug: "fixture",
    version: "1",
  });
  const cipher = await prepareLCodeCredentialStore(join(dir, "credentials.json"), { env: {} });
  const owner = new ModelPrivacyOwner(store, async () => cipher);
  t.after(async () => {
    store.close();
    const target = resolve(dir);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes("privacy-replay-"));
    await rm(target, { recursive: true, force: true });
  });
  const calls: ModelRequest[] = [];
  const reply: {
    generate: (r: ModelRequest) => Promise<ModelResult>;
    stream: (r: ModelRequest) => AsyncIterable<ModelEvent>;
  } = {
    generate: async () => ({
      text: "ok",
      finishReason: "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
    stream: async function* () {
      yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const wrap = (
    provider = "fixture-a",
    currentOwner = owner,
    policy: () => EffectiveProviderExecutionPolicy = () => resolveProviderExecutionPolicy(),
  ) =>
    withModelPrivacy(
      createModel({
        providerId: createModelProviderId(provider),
        modelId: createModelId("fixture"),
        properties: {
          contextWindow: 200000,
          inputFormat: {
            supportsText: true,
            supportsImage: false,
            supportsAudio: false,
            supportsVideo: false,
            supportsPdf: false,
          },
          outputFormat: { supportsText: true },
          supportsToolCall: true,
          supportsJsonSchemaOutput: false,
          supportsNativeWebSearch: false,
          supportsMidConversationSystem: true,
          requiresMfjsToolSchema: false,
        },
        optionSpecs: {
          maxOutputTokens: { max: 64, map: "{}" },
          reasoningLevel: { values: ["low"], map: "{}" },
        },
        executor: {
          generateText: async (r) => {
            calls.push(r);
            return reply.generate(r);
          },
          streamText: async function* (r) {
            calls.push(r);
            yield* reply.stream(r);
          },
        },
      }),
      { owner: currentOwner, scope: () => scope, policy },
    );
  return { scope, store, cipher, owner, calls, reply, wrap };
}

export async function collect(events: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
  const result: ModelEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}
