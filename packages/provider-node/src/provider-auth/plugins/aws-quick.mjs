import { createHash, randomUUID } from "node:crypto";
import { handleChatCompletions } from "../vendor/aws-quick/lib/handler.mjs.source";
import { MODELS } from "../vendor/aws-quick/lib/translate.mjs.source";
import { planName } from "../vendor/aws-quick/lib/usage.mjs.source";
import { createSessionStore } from "../vendor/aws-quick/lib/sessions.mjs.source";
import { startOAuthLogin, refreshSession } from "../vendor/aws-quick/lib/oauth.mjs.source";
import { createQuickNetworking, quickFetch } from "./aws-quick-network.mjs";
import {
  quickDiscovery,
  quickGrant,
  quickDeviceId,
  sessionFromQuickGrant,
} from "./aws-quick-session.mjs";
import { readQuickDesktop } from "./aws-quick-local.mjs";

const id = "aws-quick";
const baseURL = "https://quick.aws.com/lcode-aws-quick/v1";
const fail = (status, message) =>
  Response.json({ error: { type: "invalid_request_error", message } }, { status });

export async function createAwsQuickPlugin(input) {
  const networking = createQuickNetworking(input);
  const sessions = createSessionStore({ max: 200 });
  const pending = new Set(),
    operations = new Set();
  const oauthMethod = (paste) => ({
    type: "oauth",
    label: paste ? "Copy sign-in link and paste callback address" : "Browser OAuth sign-in",
    ...(paste
      ? {
          prompts: [
            {
              key: "discoveryUrl",
              type: "text",
              message: "Discovery callback address (optional, for another device)",
              optional: true,
              validate: (value) => {
                try {
                  quickDiscovery(value);
                } catch {
                  return "Enter the complete first discovery callback address";
                }
              },
            },
          ],
        }
      : {}),
    authorize: async (inputs = {}) => {
      const controller = new AbortController();
      const signal = input.operationSignal?.();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      let started;
      try {
        started = await startOAuthLogin({
          signal: controller.signal,
          fetchImpl: quickFetch(input, controller.signal),
          discovery: paste ? quickDiscovery(inputs.discoveryUrl) : undefined,
        });
      } catch (error) {
        signal?.removeEventListener("abort", abort);
        throw error;
      }
      const cancel = () => {
        controller.abort();
        started.cancel();
        pending.delete(cancel);
        signal?.removeEventListener("abort", abort);
      };
      pending.add(cancel);
      return {
        url: started.url,
        method: paste ? "code" : "auto",
        ...(paste ? { suppressAutoOpen: true } : {}),
        instructions: paste
          ? "Copy this link into your browser. Paste the final callback address here. If another device cannot reach this Host, put the first discovery callback address in the optional field and start again."
          : "Open the sign-in link on this Host and complete Amazon Quick sign-in. No desktop app is required.",
        cancel,
        callback: async (code) => {
          const completing = input.operationSignal?.();
          completing?.addEventListener("abort", cancel, { once: true });
          if (completing?.aborted) cancel();
          try {
            const session = await (paste ? started.submit(code) : started.done);
            controller.signal.throwIfAborted();
            return { ...quickGrant(session), type: "success" };
          } catch (error) {
            if (error.kind === "discovery-saved")
              throw new Error(
                "Paste the first discovery callback address into the optional field and start again",
              );
            throw error;
          } finally {
            completing?.removeEventListener("abort", cancel);
            cancel();
          }
        },
      };
    },
  });
  const hooks = {
    config: async (config) => {
      config.provider ??= {};
      config.provider[id] = {
        name: "Amazon Quick",
        api: baseURL,
        npm: "@ai-sdk/openai-compatible",
        models: {},
      };
    },
    provider: {
      id,
      models: async () =>
        Object.fromEntries(
          MODELS.map((model) => [
            model.id,
            {
              name: model.name + " (server routed)",
              api: { url: baseURL, npm: "@ai-sdk/openai-compatible" },
              limit: { context: 1_000_000, output: 64_000 },
              tool_call: true,
              reasoning: true,
              attachment: true,
              reasoningEfforts: ["off", "low", "medium", "high", "max"],
              capabilities: {
                reasoning: true,
                toolcall: true,
                input: { text: true, image: true },
                output: { text: true },
              },
              routingPortability: "provider-session-bound",
            },
          ]),
        ),
    },
    auth: {
      provider: id,
      refreshLead: 120_000,
      methods: [
        oauthMethod(false),
        oauthMethod(true),
        {
          type: "oauth",
          label: "Import Amazon Quick desktop sign-in",
          authorize: async () => ({
            method: "auto",
            instructions:
              "Read the active Amazon Quick desktop sign-in on this Host. Browser OAuth can be used without the desktop app.",
            callback: async () => ({
              ...quickGrant(await readQuickDesktop(input), "desktop"),
              type: "success",
            }),
          }),
        },
      ],
      refresh: async (auth) => {
        const session =
          auth.source === "desktop"
            ? await readQuickDesktop(input)
            : await refreshSession(sessionFromQuickGrant(auth), { fetchImpl: quickFetch(input) });
        return quickGrant(session, auth.source, auth.accountId);
      },
      loader: async (getAuth) => ({
        baseURL,
        fetch: async (request, init = {}) => {
          const url = new URL(request.url);
          if (url.origin !== new URL(baseURL).origin || !url.pathname.endsWith("/chat/completions"))
            return fail(404, "Amazon Quick supports chat/completions only");
          const body = JSON.parse(await request.text());
          if (!MODELS.some((m) => m.id === body.model))
            return fail(400, "Unknown Amazon Quick routing mode");
          const auth = await getAuth(),
            session = sessionFromQuickGrant(auth);
          const signal = init.signal ?? request.signal;
          signal.throwIfAborted();
          const scope = request.headers.get("x-lcode-quick-scope") || randomUUID();
          const identity = createHash("sha256")
            .update(JSON.stringify([auth.accountId, scope]))
            .digest("hex");
          const operation = networking.begin(signal);
          operations.add(operation);
          const close = async () => {
            try {
              await operation.close();
            } finally {
              operations.delete(operation);
            }
          };
          const backend = {
            direct: true,
            outpostId: async () => quickDeviceId(auth.accountId),
            session: async () => ({ ...session, id_token: session.jwt }),
          };
          let response;
          try {
            response = await networking.run(operation, () =>
              handleChatCompletions({
                body,
                outpostMgr: { ensure: async () => backend },
                sessions,
                signal: operation.signal,
                // surfaceType 是固定源已验证的协议枚举，不能依据 Host OS 猜造新值。
                options: {
                  showQuickTools: false,
                  ...(input.awsQuickFixtureOrigin && input.awsQuickFixtureTiming
                    ? {
                        headerWaitMs: input.awsQuickFixtureTiming.headerWaitMs,
                        idleTimeoutMs: input.awsQuickFixtureTiming.idleTimeoutMs,
                      }
                    : {}),
                  identity,
                  fetchImpl: quickFetch(input, operation.signal),
                  surfaceType: "QUICK_WORK_DESKTOP_WINDOWS",
                },
                effortHeader: request.headers.get("x-magpie-effort"),
              }),
            );
          } catch (error) {
            await close();
            throw error;
          }
          if (!response.body) {
            await close();
            return response;
          }
          const reader = response.body.getReader();
          return new Response(
            new ReadableStream({
              async pull(controller) {
                try {
                  const next = await reader.read();
                  if (next.done) {
                    await close();
                    controller.close();
                  } else controller.enqueue(next.value);
                } catch (error) {
                  await close().catch(() => {});
                  controller.error(error);
                }
              },
              async cancel(reason) {
                try {
                  await operation.close();
                  await reader.cancel(reason);
                } finally {
                  operations.delete(operation);
                }
              },
            }),
            { status: response.status, headers: response.headers },
          );
        },
      }),
      usage: async (getAuth) => {
        const auth = await getAuth(),
          session = sessionFromQuickGrant(auth);
        const response = await quickFetch(input)(
          new URL("/integration/quick-work/qbs-event", session.tenant_url).href,
          {
            method: "POST",
            headers: { "content-type": "application/json", Authorization: `Bearer ${session.jwt}` },
            body: JSON.stringify({
              eventType: "getAvailableEntitlementUnits",
              eventBody: {
                getAvailableEntitlementUnits: { awsAccountId: session.aws_account_id || "" },
              },
            }),
          },
        );
        if (response.status === 401)
          return { error: "Amazon Quick sign-in expired", signIn: "expired" };
        if (!response.ok) return { error: "Amazon Quick usage is unavailable", signIn: "kept" };
        const data = (await response.json()).eventResponse?.getAvailableEntitlementUnitsResponse;
        if (!data || !Array.isArray(data.entitlements))
          return { error: "Amazon Quick usage is incomplete" };
        const number = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
        const windows = data.entitlements.slice(0, 100).map((e) => ({
          name: String(e.unitType || "Quick entitlement"),
          unit: "h",
          ...(number(e.numMinsAvailable) ? { remaining: e.numMinsAvailable / 60 } : {}),
          ...(number(e.numMinsProvisioned) && number(e.numMinsAvailable)
            ? {
                amount: Math.max(0, e.numMinsProvisioned - e.numMinsAvailable) / 60,
                limit: e.numMinsProvisioned / 60,
              }
            : { quality: "partial" }),
        }));
        const trial = data.subscriptionMetadata?.freeTrialMetadata;
        const expiry = number(trial?.expiryDate)
          ? trial.expiryDate * (trial.expiryDate < 1e11 ? 1000 : 1)
          : undefined;
        return {
          windows,
          plan: planName(data.subscriptionMetadata?.subscriptionType),
          signIn: "kept",
          ...(trial?.status === "ACTIVE" && expiry && expiry <= 253402300799999
            ? { until: new Date(expiry).toISOString() }
            : {}),
        };
      },
    },
    dispose: async () => {
      for (const cancel of pending) cancel();
      await Promise.all([...operations].map((operation) => operation.close()));
    },
  };
  return hooks;
}
