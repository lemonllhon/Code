import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelErrorCode,
  ModelFailureReason,
  ModelProtocolError,
  type TraceContext,
} from "@lcode/contracts";
import type { LCodeProviderRuntimeHeadersResponse, LCodeWorkspaceRef } from "@lcode/shared";
import { createProviderRuntimeHeadersPort } from "./provider-runtime-headers.js";
import { lcodeProtocolMethods } from "@lcode/shared";
import { ProtocolRequestError, type LCodeProtocolAgentServerContext } from "./server-types.js";

const workspace = {
  workspaceKey: "workspace-key",
  workspacePath: "C:/workspace",
} satisfies LCodeWorkspaceRef;
const traceContext = {} as TraceContext;

function createPort(
  requestClient: () => Promise<LCodeProviderRuntimeHeadersResponse>,
): ReturnType<typeof createProviderRuntimeHeadersPort> {
  return createProviderRuntimeHeadersPort(
    {
      notify() {},
      requestClient,
    } as unknown as LCodeProtocolAgentServerContext,
    workspace,
  );
}

function refresh(port: ReturnType<typeof createProviderRuntimeHeadersPort>) {
  return port.refreshBeforeModelRequest({
    routingTokens: { input: 40, output: 20, total: 60, quality: "bound" },
    routingCompatibilityKey: "fixture-options",
    modelId: "model-a",
    providerId: "provider-a",
    reason: "model-request",
    sessionId: "session-a" as never,
    traceContext,
  });
}

function assertAuthMissing(error: unknown): boolean {
  assert.ok(error instanceof ModelProtocolError);
  assert.equal(error.code, ModelErrorCode.ModelRequestAuthMissing);
  assert.equal(error.context?.reason, ModelFailureReason.AuthFailed);
  return true;
}

test("routing context is negotiated and an older Host receives exactly the legacy auth shape", async () => {
  for (const supported of [false, true]) {
    let params: Record<string, unknown> | undefined;
    const port = createProviderRuntimeHeadersPort(
      {
        notify() {},
        requestClient: async (method: string, input: Record<string, unknown>) => {
          if (method === lcodeProtocolMethods.interactionProviderRoutingCapabilities) {
            if (!supported) throw new ProtocolRequestError(-32601, "Method not found");
            return { capabilities: ["single-attempt-routing-v1"] };
          }
          params = input;
          return { headersApplied: true, requestAuth: { apiKey: "synthetic" } };
        },
      } as unknown as LCodeProtocolAgentServerContext,
      workspace,
    );
    await refresh(port);
    assert.equal(Boolean(params?.routingInvocation), supported);
    if (supported) {
      const invocation = params!.routingInvocation as { tokens: unknown; compatibilityKey: string };
      assert.deepEqual(invocation.tokens, { input: 40, output: 20, total: 60, quality: "bound" });
      assert.equal(invocation.compatibilityKey, "fixture-options");
    }
  }
});

test("headersApplied=false becomes a structured request-auth failure", async () => {
  const port = createPort(async () => ({
    headersApplied: false,
    errorMessage: "credentials unavailable",
  }));

  await assert.rejects(refresh(port), assertAuthMissing);
});

test("SSH API Key routing is negotiated per Host and uses the legacy route on older Hosts", async () => {
  for (const supported of [false, true]) {
    const requests: Record<string, unknown>[] = [];
    const requestAuth = {
      desktopApiRelay: true,
      baseURL: "http://127.0.0.1:12345/v1",
      apiKey: "fixture-ticket",
    };
    const identity = "remote:ssh:fixture:22:user:/workspace";
    const port = createProviderRuntimeHeadersPort(
      {
        notify() {},
        async requestClient(method: string, input: Record<string, unknown>) {
          if (method === lcodeProtocolMethods.interactionProviderRoutingCapabilities) {
            return {
              capabilities: supported
                ? ["single-attempt-routing-v1", "desktop-api-egress-v1"]
                : ["single-attempt-routing-v1"],
            };
          }
          requests.push(input);
          return { headersApplied: true, requestAuth };
        },
      } as unknown as LCodeProtocolAgentServerContext,
      { workspaceKey: identity, workspaceIdentity: identity, workspacePath: "/workspace" },
    );
    assert.equal(port.routeApiKeys, true);
    assert.deepEqual(await refresh(port), {
      headersApplied: true,
      requestAuth: supported ? requestAuth : {},
    });
    assert.equal(requests.length, Number(supported));
    if (supported) {
      assert.equal(requests[0]?.resolveDesktopApiEgress, true);
      assert.equal(requests[0]?.routingInvocation, undefined);
    }
  }
});

test("structured Host credential failures retain request-auth attribution", async () => {
  const hostError = new ProtocolRequestError(-32603, "credential parsing failed", {
    code: ModelErrorCode.ModelRequestAuthMissing,
    reason: ModelFailureReason.AuthFailed,
  });
  const port = createPort(async () => {
    throw hostError;
  });

  await assert.rejects(refresh(port), assertAuthMissing);
});

test("timeouts and non-authentication local failures are not reclassified as auth failures", async () => {
  const timeout = new ProtocolRequestError(-32022, "timed out");
  await assert.rejects(refresh(createPort(async () => Promise.reject(timeout))), (error) => {
    assert.ok(error instanceof ProtocolRequestError);
    assert.equal(error.code, -32022);
    assert.notEqual(error, timeout);
    return true;
  });

  const localFailure = new Error("local transport failed");
  await assert.rejects(
    refresh(createPort(async () => Promise.reject(localFailure))),
    (error) => error === localFailure,
  );
});

test("sessionScopeLane and allowDetachedToolContinuation are forwarded only when present", async () => {
  const invocations: Record<string, unknown>[] = [];
  const port = createProviderRuntimeHeadersPort(
    {
      notify() {},
      requestClient: async (method: string, input: Record<string, unknown>) => {
        if (method === lcodeProtocolMethods.interactionProviderRoutingCapabilities) {
          return { capabilities: ["single-attempt-routing-v1"] };
        }
        invocations.push(input.routingInvocation as Record<string, unknown>);
        return { headersApplied: true, requestAuth: { apiKey: "synthetic" } };
      },
    } as unknown as LCodeProtocolAgentServerContext,
    workspace,
  );

  await port.refreshBeforeModelRequest({
    modelId: "gemini-4-neon",
    providerId: "oauth:antigravity-cli",
    reason: "model-request",
    sessionId: "session-a" as never,
    traceContext,
  });
  await port.refreshBeforeModelRequest({
    modelId: "gemini-4-neon",
    providerId: "oauth:antigravity-cli",
    reason: "model-request",
    sessionId: "session-a" as never,
    sessionScopeLane: "compact",
    traceContext,
  });
  await port.refreshBeforeModelRequest({
    allowDetachedToolContinuation: true,
    modelId: "gemini-4-neon",
    providerId: "oauth:antigravity-cli",
    reason: "model-request",
    sessionId: "session-a" as never,
    traceContext,
  });

  assert.equal("sessionScopeLane" in invocations[0]!, false);
  assert.equal("allowDetachedToolContinuation" in invocations[0]!, false);
  assert.equal(invocations[1]?.sessionScopeLane, "compact");
  assert.equal("allowDetachedToolContinuation" in invocations[1]!, false);
  assert.equal("sessionScopeLane" in invocations[2]!, false);
  assert.equal(invocations[2]?.allowDetachedToolContinuation, true);
});
