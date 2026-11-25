import { z } from "zod";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type { AuthDriver, AuthDriverFactory } from "@lcode/provider-node";
import {
  providerAccountModelSchema,
  providerAccountCheckinStateSchema,
  type ProviderAccountChannel,
  type ProviderAccount,
} from "@lcode/shared";

export async function loadProviderAuthChannels(
  channels: readonly { id: string; name: string }[],
  factory: AuthDriverFactory,
  retire: (driver: AuthDriver) => void,
): Promise<readonly ProviderAccountChannel[]> {
  return Promise.all(
    channels.map(async (channel) => {
      let driver: AuthDriver | undefined;
      try {
        driver = await factory(channel.id);
        return {
          ...channel,
          methods: await driver.methods(),
          checkinSupported: Boolean(driver.checkin),
        };
      } catch {
        return { ...channel, methods: [], error: "Authorization driver unavailable" };
      } finally {
        // 探测结果可独立使用，临时 driver 失败仍归 Host 的原清理账本。
        if (driver) retire(driver);
      }
    }),
  );
}
export const PROVIDER_AUTH_CHANNELS = [
  ["bigmodel", "BigModel Coding Plan"],
  ["zai", "Z.AI Coding Plan"],
  ["codex", "OpenAI Codex"],
  ["chatgpt-api", "ChatGPT API"],
  ["copilot", "GitHub Copilot"],
  ["gemini", "Google Gemini CLI"],
  ["antigravity-cli", "Antigravity CLI"],
  ["claude", "Claude Code"],
  ["cline", "Cline"],
  ["commandcode-plan", "Command Code"],
  ["cursor", "Cursor"],
  ["devin", "Devin"],
  ["dumate", "Baidu DuMate"],
  ["aws-quick", "Amazon Quick"],
  ["factory", "Factory"],
  ["grok", "Grok"],
  ["kiro", "Kiro"],
  ["minimax-code", "MiniMax Coding Plan"],
  ["minimax-code-global", "MiniMax Global"],
  ["mimo-app", "MiMo"],
  ["qoder", "Qoder"],
  ["qoder-cn", "Qoder CN"],
  ["trae-cn", "Trae CN"],
  ["trae-global", "Trae Global"],
  ["workbuddy", "WorkBuddy"],
  ["workbuddy-ai", "WorkBuddy AI"],
  ["zed", "Zed"],
].map(([id, name]) => ({ id: id!, name: name! }));
export const grantSchema = z.object({ type: z.enum(["oauth", "api"]) }).passthrough();
export const modelSchema = providerAccountModelSchema
  .extend({ baseURL: z.string().url() })
  .strict();
export const accountSchema = z
  .object({
    connectionId: z.string().uuid(),
    // 读取与事务写入共用同一身份，避免旧账号进入第二个调度池或再次授权时重复连接。
    channelId: z.string().transform(normalizeProviderAuthChannelId),
    displayName: z.string(),
    enabled: z.boolean(),
    generation: z.number().int(),
    catalogCheckedAt: z.string().datetime().optional(),
    restoreEpoch: z.string().uuid().optional(),
    routingEpoch: z.number().int().nonnegative().optional(),
    checkin: providerAccountCheckinStateSchema.optional(),
    grant: grantSchema,
    models: z.array(modelSchema),
    error: z.string().optional(),
    authorizationStatus: z.enum(["expired", "kept", "renewed"]).optional(),
  })
  .strict();
export const storeSchema = z
  .object({ version: z.literal(1), accounts: z.array(accountSchema) })
  .strict();
export type StoredAccount = z.infer<typeof accountSchema>;
export function projectProviderAccount(account: StoredAccount, running = false): ProviderAccount {
  return {
    connectionId: account.connectionId,
    channelId: account.channelId,
    displayName: account.displayName,
    enabled: account.enabled,
    status: account.error ? "error" : "ready",
    models: account.models.map(({ baseURL: _url, ...model }) => model),
    ...(account.checkin || running
      ? {
          checkin: {
            ...account.checkin,
            automatic: account.checkin?.automatic ?? false,
            ...(running ? { running: true } : {}),
          },
        }
      : {}),
    ...(account.error ? { error: account.error } : {}),
    ...(account.authorizationStatus ? { authorizationStatus: account.authorizationStatus } : {}),
  };
}
