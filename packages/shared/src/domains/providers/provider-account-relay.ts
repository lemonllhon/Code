import { z } from "zod";
import { routingInvocationSchema } from "./provider-routing.js";

/** 仅受信 Desktop Host ↔ Server stdio 使用，不注册到 Renderer/HTTP 服务集合。 */
export const PROVIDER_ACCOUNT_RELAY_CHANNEL = "host-provider-account-relay";
export const PROVIDER_ACCOUNT_RELAY_ENV = "LCODE_REMOTE_PROVIDER_ACCOUNT_RELAY";
export const PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES = 32 * 1024 * 1024;
export const PROVIDER_ACCOUNT_RELAY_CHUNK_BYTES = 64 * 1024;
export const PROVIDER_OAUTH_TICKET_EXPIRY_HEADER = "x-lcode-oauth-ticket-expired";
export const PROVIDER_OAUTH_TICKET_EXPIRY_RELAY_CAPABILITY = "oauth-ticket-expiry-proof-v1";
export const PROVIDER_ROUTING_FAILOVER_HEADER = "x-lcode-routing-failover";
export const PROVIDER_ROUTING_FAILOVER_RELAY_CAPABILITY = "routing-account-failover-v1";
export const PROVIDER_API_RELAY_KEY_ID_HEADER = "x-lcode-api-relay-key-id";
export const PROVIDER_API_RELAY_FAILURE_HEADER = "x-lcode-api-relay-unavailable";
export const PROVIDER_API_RELAY_UNAVAILABLE = "desktop_api_relay_unavailable";

const protocol = z.enum(["anthropic-messages", "openai-chat-completions", "openai-responses"]);
const endpointKey = z.string().regex(/^[0-9a-f]{64}$/u);
export const providerApiRelayTargetSchema = z
  .object({
    providerId: z.string().min(1).max(256),
    modelId: z.string().min(1).max(512),
    protocol,
    endpointKey,
    legacyProxyKey: endpointKey.optional(),
  })
  .strict();
export type ProviderApiRelayTarget = z.infer<typeof providerApiRelayTargetSchema>;

export const providerAccountRelayRequestIdSchema = z.string().uuid();
export const providerAccountRelayOpenSchema = z
  .object({
    requestId: providerAccountRelayRequestIdSchema,
    channelId: z.string().min(1).max(256),
    modelId: z.string().min(1).max(512),
    protocol,
    sessionId: z.string().max(4096).optional(),
    routingInvocation: routingInvocationSchema.optional(),
    oauthTicketExpiryProof: z.literal(true).optional(),
    routingFailoverHint: z.literal(true).optional(),
    apiKeyRelay: z
      .object({
        endpointKey,
        legacyProxyKey: endpointKey.optional(),
        keyId: z.string().min(1).max(256).optional(),
      })
      .strict()
      .optional(),
    body: z
      .string()
      .max(Math.ceil(PROVIDER_ACCOUNT_RELAY_MAX_BODY_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/u)
      .refine((value) => value.length % 4 === 0),
    headers: z
      .object({
        "anthropic-version": z.string().max(1024).optional(),
        "anthropic-beta": z.string().max(4096).optional(),
        accept: z.string().max(1024).optional(),
      })
      .strict(),
  })
  .strict();
export type ProviderAccountRelayOpen = z.infer<typeof providerAccountRelayOpenSchema>;

export const providerAccountRelayHeadSchema = z
  .object({
    status: z.number().int().min(200).max(599),
    headers: z
      .object({
        "content-type": z.string().optional(),
        "retry-after": z.string().optional(),
        "retry-after-ms": z.string().optional(),
        "x-lcode-rate-limit-scope": z
          .enum(["key", "model", "pool", "provider", "request", "shared"])
          .optional(),
        "x-lcode-credit-exhausted": z.literal("codex").optional(),
        "x-lcode-quota-reset-at": z
          .string()
          .regex(/^\d{1,16}$/u)
          .optional(),
        "x-zcode-connection-id": z.string().optional(),
        "x-zcode-routing-strategy": z.string().optional(),
        "x-zcode-routing-reason": z.string().optional(),
        [PROVIDER_OAUTH_TICKET_EXPIRY_HEADER]: z.literal("1").optional(),
        [PROVIDER_ROUTING_FAILOVER_HEADER]: z.literal("account").optional(),
      })
      .strict(),
  })
  .strict();
export type ProviderAccountRelayHead = z.infer<typeof providerAccountRelayHeadSchema>;

export const providerAccountRelayChunkSchema = z.discriminatedUnion("done", [
  z.object({ done: z.literal(true) }).strict(),
  z
    .object({
      done: z.literal(false),
      data: z
        .string()
        .max(Math.ceil(PROVIDER_ACCOUNT_RELAY_CHUNK_BYTES / 3) * 4)
        .regex(/^[A-Za-z0-9+/]*={0,2}$/u)
        .refine((value) => value.length % 4 === 0),
    })
    .strict(),
]);
export type ProviderAccountRelayChunk = z.infer<typeof providerAccountRelayChunkSchema>;
